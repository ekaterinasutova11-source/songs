import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/data.dart';
import 'package:songs/lyrics.dart';
import 'package:songs/timed_lyrics.dart';

import 'timed_lyrics_test.dart' show timedSong;

void main() {
  test('shared plus timing requires known matching durations and never rewrites metadata', () {
    expect(timingDurationsMatch(180, 180.09), isTrue);
    expect(timingDurationsMatch(180, 180.1), isTrue);
    for (final value in [180.11, 179.8, 0, double.nan]) {
      expect(timingDurationsMatch(180, value.toDouble()), isFalse);
    }
    expect(timingDurationsMatch(null, 180), isFalse);
    final base = timedSong();
    final song = Song(
      key: base.key,
      title: base.title,
      variants: [
        ...base.variants,
        const AudioVariant(
          kind: 'plus',
          label: '',
          file: SongFile(name: 'Demo +.mp3'),
        ),
      ],
      lyricsFile: base.lyricsFile,
      meta: base.meta,
    );
    expect(
      validTimings(song, 'Первая\nВторая строка', trackName: 'Demo +.mp3'),
      isNull,
    );
    final shared = validTimings(
      song,
      'Первая\nВторая строка',
      trackName: 'Demo +.mp3',
      compatibleSourceTrack: 'Demo -.mp3',
    );
    expect(shared?['track'], 'Demo +.mp3');
    expect((song.meta['timings'] as Map)['track'], 'Demo -.mp3');
    expect(
      validTimings(
        song,
        'Первая\nИзменённая строка',
        trackName: 'Demo +.mp3',
        compatibleSourceTrack: 'Demo -.mp3',
      ),
      isNull,
    );
  });

  for (final entry in readingFonts.entries) {
    testWidgets(
      'timed and untimed rows preserve ${entry.key} and one gutter without fading',
      (tester) async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: TimedLyrics(
                song: timedSong(),
                text: 'Первая\nВторая строка',
                style: entry.value,
                position: const Duration(seconds: 154),
                onSeek: (_, _) {},
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final rows = find.byType(FormattedLyrics);
        expect(rows, findsNWidgets(2));
        for (final widget in tester.widgetList<FormattedLyrics>(rows)) {
          expect(widget.style, entry.value);
        }
        expect(
          tester.getTopLeft(rows.first).dx,
          tester.getTopLeft(rows.last).dx,
        );
        expect(
          find.descendant(
            of: find.byType(TimedLyrics),
            matching: find.byType(AnimatedOpacity),
          ),
          findsNothing,
        );
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
    testWidgets(
      'timing editor keeps ${entry.key} and does not save an untouched draft',
      (tester) async {
        clearTimingDrafts();
        var saves = 0;
        await tester.pumpWidget(
          MaterialApp(
            home: TimingEditorPage(
              song: timedSong(),
              text: 'Первая\nВторая строка',
              style: entry.value,
              currentPosition: (_) => null,
              save: (_) async {
                saves++;
              },
            ),
          ),
        );
        await tester.pumpAndSettle();
        for (final row in tester.widgetList<FormattedLyrics>(
          find.byType(FormattedLyrics),
        )) {
          expect(row.style, entry.value);
        }
        expect(saves, 0);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  testWidgets(
    'choosing another minus starts exactly that track without writing timings',
    (tester) async {
      final base = timedSong();
      final song = Song(
        key: base.key,
        title: base.title,
        lyricsFile: base.lyricsFile,
        meta: base.meta,
        variants: [
          ...base.variants,
          const AudioVariant(
            kind: 'minus',
            label: 'другая',
            file: SongFile(name: 'Demo - другая.mp3'),
          ),
        ],
      );
      String? played;
      await tester.pumpWidget(
        MaterialApp(
          home: TimingEditorPage(
            song: song,
            text: 'Первая\nВторая строка',
            currentPosition: (_) => null,
            save: (_) async => fail('timing was saved by selecting a track'),
            playTrack: (v) async {
              played = v.file.name;
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Минус · другая').last);
      await tester.pumpAndSettle();
      expect(played, 'Demo - другая.mp3');
      expect(
        tester.widget<TextField>(find.byType(TextField).first).controller!.text,
        '',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
