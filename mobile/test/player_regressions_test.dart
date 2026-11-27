import 'dart:async';

import 'package:flutter/material.dart';
import 'package:songs/player.dart';
import 'package:songs/data.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:songs/timed_lyrics.dart';

import 'release_05_test.dart' show PreviewPlayer;
import 'timed_lyrics_test.dart' show timedSong;

class SeekSpy extends PreviewPlayer {
  final seeks = <Duration>[];
  @override
  Future<void> seekTo(Duration target) async {
    seeks.add(target);
    await super.seekTo(target);
  }
}

class AppearingPlayer extends PreviewPlayer {
  bool visible = false;
  @override
  bool get hasTrack => visible;
  void show() {
    visible = true;
    notifyListeners();
  }
}

void main() {
  testWidgets(
    'following expanded lyrics scrolls only the reader and keeps transport visible',
    (tester) async {
      tester.view.physicalSize = const Size(390, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final player = PreviewPlayer()..expand();
      final source = timedSong();
      final lines = List.generate(60, (i) => 'Line $i');
      player.at = Duration.zero;
      player.lyrics = lines.join('\n');
      player.playingSong = Song(
        key: source.key,
        title: source.title,
        variants: source.variants,
        lyricsFile: source.lyricsFile,
        meta: {
          'timings': {
            ...source.meta['timings'] as Map,
            'lines': [
              for (var i = 0; i < lines.length; i++)
                {'line': i, 'seconds': i * 2.0, 'text': lines[i]},
            ],
          },
        },
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                const Expanded(child: Text('Materials')),
                SongsPlayerSheet(
                  controller: player,
                  maximumHeight: 650,
                  workingHeight: 320,
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final play = find.byTooltip('Пауза');
      final before = tester.getCenter(play);
      player.at = const Duration(seconds: 100);
      player.notifyListeners();
      await tester.pumpAndSettle();
      final reader = find.byKey(const ValueKey('player-lyrics-scroll'));
      final readerScroll = tester.state<ScrollableState>(
        find.descendant(of: reader, matching: find.byType(Scrollable)).first,
      );
      expect(readerScroll.position.pixels, greaterThan(0));
      expect(tester.getCenter(play).dy, closeTo(before.dy, .5));
      final frame = tester.getRect(
        find.byKey(const ValueKey('player-sheet-frame')),
      );
      expect(tester.getCenter(play).dy, greaterThan(frame.top + 30));
      expect(tester.getCenter(play).dy, lessThan(frame.bottom));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
  test(
    'pause bypasses a blocked seek and respects a later play intent',
    () async {
      final seekGate = Completer<void>();
      final nativePause = Completer<void>();
      final queue = LatestSeekQueue((_) => seekGate.future);
      final seek = queue.request(const Duration(seconds: 30));
      await Future<void>.delayed(Duration.zero);
      bool wantsPlay = false, currentNative = true, pauseCalled = false;
      var resumes = 0;
      final pause = pauseRespectingLatestIntent(
        pauseNative: () {
          pauseCalled = true;
          return nativePause.future;
        },
        resumeStillWanted: () => wantsPlay && currentNative,
        resumeCurrent: () => resumes++,
      );
      expect(pauseCalled, isTrue); // Still pending seek cannot delay the halt.
      wantsPlay =
          true; // Explicit Play while native pause acknowledgement is late.
      nativePause.complete();
      await pause;
      expect(resumes, 1);
      seekGate.complete();
      await seek;
    },
  );
  test(
    'late pause never resumes after another pause or native replacement',
    () async {
      for (final replaceNative in [false, true]) {
        final nativePause = Completer<void>();
        bool wantsPlay = true, currentNative = true;
        var resumes = 0;
        final pause = pauseRespectingLatestIntent(
          pauseNative: () => nativePause.future,
          resumeStillWanted: () => wantsPlay && currentNative,
          resumeCurrent: () => resumes++,
        );
        if (replaceNative) {
          currentNative = false;
        } else {
          wantsPlay = false;
        }
        nativePause.complete();
        await pause;
        expect(resumes, 0);
      }
    },
  );
  testWidgets('control rows are centered and the play button is on the axis', (
    tester,
  ) async {
    for (final width in [320.0, 390.0]) {
      tester.view.physicalSize = Size(width, 1000);
      tester.view.devicePixelRatio = 1;
      final player = PreviewPlayer();
      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(
              size: Size(width, 1000),
              textScaler: TextScaler.linear(1.3),
            ),
            child: Scaffold(
              body: SongsPlayer(
                controller: player,
                onPitch: () {},
                onReturnToSong: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final play = tester.getCenter(find.byTooltip('Пауза')).dx;
      expect(play, closeTo(width / 2, .5));
      final back = tester.getCenter(find.byTooltip('Назад на 5 секунд')).dx;
      final forward = tester.getCenter(find.byTooltip('Вперёд на 5 секунд')).dx;
      expect(play - back, closeTo(forward - play, .5));
      final start = tester.getCenter(find.byTooltip('К началу')).dx;
      final repeat = tester.getCenter(find.byTooltip('Повторять запись')).dx;
      expect(play - start, closeTo(repeat - play, .5));
      expect(find.byTooltip('Работа с треком'), findsOneWidget);
      expect(find.byTooltip('Закрыть проигрыватель'), findsOneWidget);
      expect(find.byType(Slider), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    }
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });

  testWidgets(
    'working sheet measures its contents after the first track arrives without a blank tail',
    (tester) async {
      tester.view.physicalSize = const Size(390, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final player = AppearingPlayer();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                const Expanded(child: Text('Материалы')),
                SongsPlayerSheet(
                  controller: player,
                  maximumHeight: 650,
                  workingHeight: 560,
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('player-sheet-frame')), findsNothing);
      player.show();
      await tester.pumpAndSettle();
      final frame = find.byKey(const ValueKey('player-sheet-frame'));
      final actual = tester.getSize(find.byType(SongsPlayer)).height;
      expect(tester.getSize(frame).height, closeTo(actual + 30, .5));
      expect(tester.getSize(frame).height, lessThan(560));
      expect(
        find.descendant(of: frame, matching: find.byType(Card)),
        findsNothing,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );

  test(
    'native seeks retain only the active target and the newest pending target',
    () async {
      final gate = Completer<void>();
      final applied = <Duration>[];
      final queue = LatestSeekQueue((target) async {
        applied.add(target);
        if (applied.length == 1) await gate.future;
      });
      final a = queue.request(const Duration(seconds: 10));
      await Future<void>.delayed(Duration.zero);
      final b = queue.request(const Duration(seconds: 20));
      final c = queue.request(const Duration(seconds: 30));
      gate.complete();
      expect(await a, false);
      expect(await b, false);
      expect(await c, true);
      expect(applied, [
        const Duration(seconds: 10),
        const Duration(seconds: 30),
      ]);
    },
  );
  testWidgets(
    'sheet follows the finger continuously from full height to paused handle',
    (tester) async {
      tester.view.physicalSize = const Size(390, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final player = PreviewPlayer()..expand();
      final before = player.position;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                const Expanded(child: Text('Материалы')),
                SongsPlayerSheet(
                  controller: player,
                  maximumHeight: 600,
                  workingHeight: 320,
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final frame = find.byKey(const ValueKey('player-sheet-frame'));
      final handle = find.byKey(const ValueKey('player-sheet-handle'));
      expect(tester.getSize(frame).height, 600);
      final gesture = await tester.startGesture(tester.getCenter(handle));
      await gesture.moveBy(const Offset(0, 24));
      await tester.pump();
      await gesture.moveBy(const Offset(0, 126));
      await tester.pump();
      expect(
        tester.getSize(frame).height,
        allOf(greaterThan(30), lessThan(600)),
      );
      await gesture.moveBy(const Offset(0, 600));
      await tester.pump();
      expect(tester.getSize(frame).height, 30);
      await gesture.up();
      await tester.pumpAndSettle();
      expect(player.presentation, PlayerPresentation.hidden);
      expect(player.isPlaying, false);
      expect(player.position, before);
      final reopen = await tester.startGesture(tester.getCenter(handle));
      await reopen.moveBy(const Offset(0, -24));
      await tester.pump();
      await reopen.moveBy(const Offset(0, -196));
      await tester.pump();
      expect(tester.getSize(frame).height, greaterThan(100));
      await reopen.up();
      await tester.pumpAndSettle();
      expect(player.presentation, isNot(PlayerPresentation.hidden));
      expect(player.isPlaying, false);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
  testWidgets(
    'waveform drag previews locally and performs exactly one native seek on release',
    (tester) async {
      final player = SeekSpy();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(child: SongsPlayer(controller: player)),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final wave = find.byWidgetPredicate(
        (w) => w is CustomPaint && w.painter is WaveformPainter,
      );
      final rect = tester.getRect(wave);
      final drag = await tester.startGesture(
        Offset(rect.left + 10, rect.center.dy),
      );
      await drag.moveBy(const Offset(100, 0));
      await tester.pump();
      await drag.moveBy(const Offset(100, 0));
      await tester.pump();
      expect(player.seeks, isEmpty);
      await drag.up();
      await tester.pumpAndSettle();
      expect(player.seeks, hasLength(1));
      expect(player.seeks.single.inSeconds, greaterThan(0));
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
  testWidgets(
    'timing mini slider previews locally and commits only on release',
    (tester) async {
      final player = SeekSpy();
      await tester.pumpWidget(
        MaterialApp(
          home: TimingEditorPage(
            song: timedSong(),
            text: 'Первая\nВторая строка',
            player: player,
            currentPosition: (_) => player.position,
            save: (_) async {},
          ),
        ),
      );
      await tester.pumpAndSettle();
      final slider = find.byType(Slider);
      final rect = tester.getRect(slider);
      final drag = await tester.startGesture(rect.center);
      await drag.moveBy(const Offset(30, 0));
      await tester.pump();
      await drag.moveBy(const Offset(30, 0));
      await tester.pump();
      expect(player.seeks, isEmpty);
      await drag.up();
      await tester.pumpAndSettle();
      expect(player.seeks, hasLength(1));
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );

  testWidgets(
    'timing editor with live player reserves only one compact bottom row',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final player = PreviewPlayer();
      await tester.pumpWidget(
        MaterialApp(
          home: TimingEditorPage(
            song: timedSong(),
            text: 'Первая\nВторая строка',
            player: player,
            currentPosition: (_) => player.position,
            save: (_) async {},
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.getSize(find.byType(Slider)).height, lessThanOrEqualTo(80));
      expect(
        tester.getTopLeft(find.textContaining('Выберите минусовку')).dy,
        lessThan(200),
      );
      expect(find.byType(TextField).hitTestable(), findsWidgets);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
}
