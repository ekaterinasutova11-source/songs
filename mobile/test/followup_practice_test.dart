import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/data.dart';
import 'package:songs/metronome_controller.dart';
import 'package:songs/timed_lyrics.dart';

import 'metronome_phase_test.dart' show PhaseBackend;

class DelayedStart extends PhaseBackend {
  final gate = Completer<void>();
  @override
  Future<Map<String, dynamic>> start(MetronomeSettings settings) async {
    final result = await super.start(settings);
    await gate.future;
    return result;
  }
}

void main() {
  test(
    'website delta-encoded beats survive mobile read and save boundaries',
    () {
      const website = '125,500,600,700';
      final beats = decodeBeatGrid(website);
      expect(beats, [.125, .625, 1.225, 1.925]);
      expect(encodeBeatGrid(beats), website);
      expect(decodeBeatGrid('0,500,-100'), isEmpty);
      expect(decodeBeatGrid('bad'), isEmpty);
    },
  );
  test(
    'latest tempo is delivered even when start acknowledgement is delayed',
    () async {
      final backend = DelayedStart();
      final metro = MetronomeController(backend: backend);
      final start = metro.start();
      await Future<void>.delayed(Duration.zero);
      metro.setBpm(133);
      backend.gate.complete();
      await start;
      expect(backend.config!.bpm, 133);
      expect(backend.updates, greaterThan(0));
      metro.dispose();
      await backend.bus.close();
    },
  );

  test(
    'linked grid and source position travel to native; pause stops clock',
    () async {
      final backend = PhaseBackend();
      final metro = MetronomeController(backend: backend);
      await metro.syncToPlayer(
        position: 1.1,
        speed: 1.25,
        playing: true,
        trackBeats: [0, .5, 1.1, 1.8],
      );
      expect(backend.config!.trackBeats, [0, .5, 1.1, 1.8]);
      expect(backend.config!.trackPosition, 1.1);
      expect(backend.config!.playbackSpeed, 1.25);
      await metro.syncToPlayer(position: 1.1, speed: 1.25, playing: false);
      expect(backend.running, false);
      metro.dispose();
      await backend.bus.close();
    },
  );

  test('PDF upload keeps nested source labels inside its song', () {
    final file = pdfUploadName('Example', 'ноты (1).pdf');
    expect(parseFileName(file).title, 'Example');
    expect(file, 'Example (ноты  1).pdf');
  });

  testWidgets(
    'derived track timings select and highlight the matching source second',
    (tester) async {
      const text = 'First\nSecond';
      final song = Song(
        key: 'example',
        title: 'Example',
        variants: const [
          AudioVariant(
            kind: 'minus',
            label: '+2',
            file: SongFile(
              name: 'Example - (+2).mp3',
              size: 10,
              modified: 'new',
            ),
          ),
        ],
        lyricsFile: const SongFile(name: 'Example.txt', modified: 'text'),
        meta: {
          'timingsByTrack': {
            'Example - (+2).mp3': {
              'version': 1,
              'track': 'Example - (+2).mp3',
              'trackSize': 10,
              'trackModified': 'new',
              'lyrics': 'Example.txt',
              'lyricsModified': 'text',
              'lines': [
                {'line': 0, 'seconds': 0, 'text': 'First'},
                {'line': 1, 'seconds': 10, 'text': 'Second'},
              ],
            },
          },
        },
      );
      final timings = validTimings(song, text, trackName: 'Example - (+2).mp3');
      expect(activeTimingLine(timings, const Duration(seconds: 11)), 1);
      expect(validTimings(song, text, trackName: 'unrelated.mp3'), isNull);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ListView(
              children: [
                TimedLyrics(
                  song: song,
                  text: text,
                  trackName: 'Example - (+2).mp3',
                  position: const Duration(seconds: 11),
                  onSeek: (_, _) {},
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Следуем за музыкой'), findsOneWidget);
      expect(find.text('0:10:00'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('timing-active-highlight')),
        findsOneWidget,
      );
    },
  );
}
