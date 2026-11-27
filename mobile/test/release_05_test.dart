import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/player.dart';
import 'package:songs/main.dart';
import 'package:songs/metronome.dart';

import 'widget_test.dart' show MemoryStore;
import 'metronome_test.dart' show FakeBackend;

import 'package:songs/timed_lyrics.dart';

import 'timed_lyrics_test.dart' show timedSong;

class PreviewPlayer extends PlayerController {
  bool playing = true;
  int toggles = 0;
  @override
  String? get playingFolderId => 'own';
  @override
  String? get playingFileName => 'Demo -.mp3';
  Duration at = const Duration(milliseconds: 45257);
  PreviewPlayer() {
    playingSong = timedSong();
    playingSongKey = 'demo';
    sourceFileName = 'Demo -.mp3';
    lyrics = 'Первая\nВторая строка';
    peaks = [0, .2, .8, .3, 1, .6];
  }
  @override
  bool get hasTrack => true;
  @override
  String? get songTitle => 'Песня с длинным названием';
  @override
  String? get variantName => 'Минус';
  @override
  bool get isPlaying => playing;
  @override
  bool get canSeek => true;
  @override
  Duration get duration => const Duration(minutes: 3);
  @override
  Duration get position => at;
  @override
  Future<void> pausePlayback() async {
    if (playing) toggles++;
    playing = false;
    notifyListeners();
  }

  @override
  Future<void> togglePlayback() async {
    playing = !playing;
    toggles++;
    notifyListeners();
  }

  @override
  Future<void> seekTo(Duration requested) async {
    seekRevision++;
    at = boundedSeek(requested, duration);
    notifyListeners();
  }
}

void main() {
  testWidgets(
    'standalone teacher metronome stays independent of playback and never writes song tempo',
    (tester) async {
      tester.view.physicalSize = const Size(390, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final backend = FakeBackend();
      final metro = MetronomeController(backend: backend, isTeacher: true);
      final player = PreviewPlayer();
      final store = MemoryStore()
        ..value = const Session(
          key: 'synthetic-teacher',
          mode: 't',
          folder: 'own',
          song: 'demo',
        );
      final writes = <Map>[];
      final api = SongsApi(
        client: MockClient((r) async {
          final body = jsonDecode(r.body) as Map;
          if (body['action'] == 'saveMeta') {
            writes.add(body);
            return http.Response('{}', 200);
          }
          return http.Response(
            jsonEncode({
              'role': 'teacher',
              'students': [
                {
                  'id': 'own',
                  'name': 'Ученик',
                  'files': [
                    {'name': 'Demo -.mp3'},
                  ],
                  'meta': {},
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }),
      );
      await tester.pumpWidget(
        SongsApp(api: api, store: store, player: player, metronome: metro),
      );
      await tester.pumpAndSettle();
      expect(find.byTooltip('Метроном к записи'), findsNothing);
      await tester.tap(find.byType(MetronomeButton));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Включить метроном'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Включить метроном'));
      await tester.pumpAndSettle();
      expect(backend.running, true);
      expect(metro.effectiveBpm, 80);
      await player.setSpeed(.75);
      await tester.pumpAndSettle();
      expect(metro.effectiveBpm, 80);
      await player.togglePlayback();
      await tester.pumpAndSettle();
      expect(backend.running, true);
      await player.togglePlayback();
      await tester.pumpAndSettle();
      expect(backend.running, true);
      await player.seekTo(const Duration(seconds: 60));
      await tester.pumpAndSettle();
      expect(find.text('Вместе с записью'), findsNothing);
      expect(find.text('Сохранить к записи'), findsNothing);
      expect(writes, isEmpty);
      await tester.pumpWidget(const SizedBox());
      await backend.bus.close();
      api.close();
    },
  );

  test('material tickets accept owned domains and reject unrelated origins or paths', () {
    expect(
      trustedMaterialUri(
        Uri.parse('https://sadzvuka.ru/media?token=synthetic'),
        {'/media'},
      ),
      true,
    );
    expect(
      trustedMaterialUri(
        Uri.parse('https://www.sadzvuka.ru/rendered?token=synthetic'),
        {'/rendered'},
      ),
      true,
    );
    for (final url in [
      'https://evil.example/media?token=x',
      'http://sadzvuka.ru/media?token=x',
      'https://sadzvuka.ru:444/media?token=x',
      'https://u@sadzvuka.ru/media?token=x',
      'https://sadzvuka.ru/other?token=x',
      'https://sadzvuka.ru/media',
    ]) {
      expect(
        trustedMaterialUri(Uri.parse(url), {'/media'}),
        false,
        reason: url,
      );
    }
  });

  test(
    'purchased domain and legacy routes parse without changing access keys',
    () {
      final route = Session.parse(
        'https://sadzvuka.ru/#/s/synthetic-key/space/moi-uchenik-12345678/song/demo',
      );
      expect(route.folder, 'moi-uchenik-12345678');
      expect(route.song, 'demo');
      expect(
        Session.parse('https://135.106.183.211/#/s/synthetic-key').key,
        route.key,
      );
    },
  );
  testWidgets(
    'old alias opens correct song; personal font comes from each session',
    (tester) async {
      for (final font in ['book', 'modern']) {
        final store = MemoryStore()
          ..value = Session(
            key: 'synthetic-$font',
            mode: 's',
            folder: 'old-space-alias',
            song: 'demo',
          );
        final api = SongsApi(
          client: MockClient((r) async {
            if (r.method == 'GET') {
              return http.Response(
                'Текст',
                200,
                headers: {'content-type': 'text/plain; charset=utf-8'},
              );
            }
            if ((jsonDecode(r.body) as Map)['action'] == 'url') {
              return http.Response(
                jsonEncode({'href': '$serverOrigin/media?token=synthetic'}),
                200,
              );
            }
            return http.Response(
              jsonEncode({
                'role': 'student',
                'ownId': 'own',
                'preferences': {'readingFont': font},
                'students': [
                  {
                    'id': 'own',
                    'name': 'Ученик',
                    'alias': 'new-space-alias',
                    'aliases': ['old-space-alias'],
                    'files': [
                      {'name': 'Demo -.mp3'},
                      {'name': 'Demo.txt'},
                    ],
                    'meta': {},
                  },
                ],
              }),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        );
        await tester.pumpWidget(SongsApp(api: api, store: store));
        await tester.pumpAndSettle();
        expect(find.text('Demo'), findsOneWidget);
        await tester.scrollUntilVisible(
          find.byTooltip('Шрифт текста'),
          150,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.tap(find.byTooltip('Шрифт текста'));
        await tester.pumpAndSettle();
        expect(
          find.text(font == 'book' ? 'Книжный' : 'Современный'),
          findsWidgets,
        );
        await tester.pumpWidget(const SizedBox());
        api.close();
      }
    },
  );
  testWidgets(
    'manual BPM and auto analysis use real estimates without starting sound',
    (tester) async {
      final backend = FakeBackend();
      final metro = MetronomeController(backend: backend);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MetronomePanel(
                controller: metro,
                analyzeTempo: () async => {'bpm': 113, 'uncertain': true},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('80 BPM'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '117');
      await tester.tap(find.text('Применить'));
      await tester.pumpAndSettle();
      expect(metro.bpm, 117);
      await tester.tap(find.text('Авто BPM'));
      await tester.pumpAndSettle();
      expect(metro.bpm, 113);
      expect(backend.starts, 0);
      expect(find.textContaining('проверьте на слух'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      metro.dispose();
      await backend.bus.close();
    },
  );
  test('hundredths display is compact; legacy input remains compatible', () {
    expect(compactTimecode(153.257), '2:33:25');
    expect(parseCompactTimecode('2:33:25'), 153.25);
    expect(parseCompactTimecode('2:33:2'), 153.2);
    expect(parseCompactTimecode('2:33.257'), 153.257);
    expect(parseCompactTimecode('1:60:00'), isNull);
    expect(parseCompactTimecode('1:20:200'), isNull);
  });
  test(
    'PDFs join their song and canonical preference survives library decoding',
    () {
      final song = groupSongs(const [
        SongFile(name: 'Песня -.mp3'),
        SongFile(name: 'Песня (Ноты).pdf'),
        SongFile(name: 'Песня (Упражнения).pdf'),
      ]).single;
      expect(song.title, 'Песня');
      expect(song.pdfs, hasLength(2));
      expect(
        Library.fromJson({
          'role': 'teacher',
          'students': [],
          'preferences': {'readingFont': 'book'},
        }).preferences['readingFont'],
        'book',
      );
    },
  );
  test(
    'collapsed handle pauses and keeps position; reopening stays paused',
    () async {
      final p = PreviewPlayer();
      p.expand();
      await p.collapse();
      expect(p.presentation, PlayerPresentation.working);
      expect(p.playing, true);
      await p.collapse();
      expect(p.presentation, PlayerPresentation.hidden);
      expect(p.playing, false);
      expect(p.position, const Duration(milliseconds: 45257));
      p.reveal();
      expect(p.playing, false);
      expect(p.toggles, 1);
      p.dispose();
    },
  );
  testWidgets(
    '320px player with large text keeps controls and waveform usable',
    (tester) async {
      tester.view.physicalSize = const Size(320, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final p = PreviewPlayer();
      await tester.pumpWidget(
        MaterialApp(
          builder: (c, child) => MediaQuery(
            data: MediaQuery.of(c).copyWith(textScaler: TextScaler.linear(1.5)),
            child: child!,
          ),
          home: Scaffold(
            body: SingleChildScrollView(
              child: SongsPlayer(
                controller: p,
                onPitch: () {},
                onReturnToSong: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byTooltip('Назад на 5 секунд'), findsOneWidget);
      expect(find.byTooltip('К началу'), findsOneWidget);
      await tester.tap(find.byTooltip('К началу'));
      await tester.pump();
      expect(p.position, Duration.zero);
      p.expand();
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      p.dispose();
    },
  );
  testWidgets(
    'saving unchanged compact timestamp retains original milliseconds',
    (tester) async {
      final original = timedSong();
      final meta = Map<String, dynamic>.from(original.meta);
      meta['timings'] = {
        ...meta['timings'] as Map,
        'lines': [
          {'line': 1, 'seconds': 153.257, 'text': 'Вторая строка'},
        ],
      };
      final song = Song(
        key: original.key,
        title: original.title,
        variants: original.variants,
        lyricsFile: original.lyricsFile,
        meta: meta,
      );
      Map<String, dynamic>? saved;
      await tester.pumpWidget(
        MaterialApp(
          home: TimingEditorPage(
            song: song,
            text: 'Первая\nВторая строка',
            currentPosition: (_) => null,
            save: (v) async {
              saved = v;
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField).last).controller!.text,
        '2:33:25',
      );
      await tester.tap(find.text('Сохранить'));
      await tester.pumpAndSettle();
      expect((saved!['lines'] as List).single['seconds'], 153.257);
    },
  );
  test(
    'derived audio action passes exact server constraints and preferences',
    () async {
      final calls = <Map>[];
      final api = SongsApi(
        client: MockClient((r) async {
          final body = jsonDecode(r.body) as Map;
          calls.add(body);
          return http.Response(
            jsonEncode(
              body['action'] == 'setPreferences'
                  ? {
                      'preferences': {'readingFont': 'book'},
                    }
                  : {
                      'href': '$serverOrigin/rendered?token=fake',
                      'name': 'Песня.mp3',
                      'published': false,
                    },
            ),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }),
      );
      const s = Session(key: 'synthetic-key', mode: 's');
      await api.setReadingFont(s, 'book');
      await api.renderAudio(s, 'folder', 'Песня -.mp3', -2, .87);
      expect(calls.last['publish'], false);
      expect(calls.last['semitones'], -2);
      expect(calls.last['speed'], .87);
      api.close();
    },
  );
}
