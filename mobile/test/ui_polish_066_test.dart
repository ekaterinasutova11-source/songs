import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/metronome.dart';
import 'package:songs/timed_lyrics.dart';
import 'package:songs/ui_settings.dart';

import 'widget_test.dart' show MemoryStore, library;
import 'metronome_test.dart' show FakeBackend;
import 'timed_lyrics_test.dart' show timedSong;

class _Ui implements UiSettingsStore {
  _Ui(this.scale);
  final double scale;
  @override
  Future<double?> readScale() async => scale;
  @override
  Future<void> writeScale(double value) async {}
}

void main() {
  for (final scale in [1.0, 1.5]) {
    testWidgets('home search hidden at320px scale$scale', (tester) async {
      tester.view.physicalSize = const Size(320, 700);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = SongsApi(
        client: MockClient(
          (_) async => http.Response(
            jsonEncode(library(role: 'teacher')),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          ),
        ),
      );
      final store = MemoryStore()
        ..value = const Session(key: 'home-search-fixture', mode: 't');
      await tester.pumpWidget(
        SongsApp(api: api, store: store, uiStore: _Ui(scale)),
      );
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNothing);
      if (find.byTooltip('Поиск учеников').evaluate().isEmpty) {
        await tester.scrollUntilVisible(
          find.byTooltip('Поиск учеников'),
          100,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await tester.ensureVisible(find.byTooltip('Поиск учеников'));
      await tester.tap(find.byTooltip('Поиск учеников'));
      await tester.pumpAndSettle();
      final field = tester.getRect(find.byType(TextField));
      final icon = tester.getRect(find.byTooltip('Поиск учеников'));
      final add = tester.getRect(find.byTooltip('Добавить ученика'));
      expect((field.center.dy - icon.center.dy).abs(), lessThan(4));
      expect((add.center.dy - icon.center.dy).abs(), lessThan(4));
      expect(field.left, greaterThanOrEqualTo(add.right));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      api.close();
    });
  }
  for (final translation in ['', '   ', 'Счастье']) {
    testWidgets('translation indicator for nonempty "$translation"', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(400, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final response = library();
      (response['students'] as List).first['meta']['happy']['translation'] =
          translation;
      final api = SongsApi(
        client: MockClient(
          (_) async => http.Response(
            jsonEncode(response),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          ),
        ),
      );
      final store = MemoryStore()
        ..value = const Session(
          key: 'translation-label-fixture',
          mode: 's',
          folder: 'demo',
        );
      await tester.pumpWidget(SongsApp(api: api, store: store));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Happy'),
        100,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        find.textContaining(' · перевод'),
        translation.trim().isEmpty ? findsNothing : findsOneWidget,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      api.close();
    });
  }
  for (final scale in [1.0, 1.5]) {
    testWidgets('inline space search stays beside sort at320px scale$scale', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 700);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final response = library();
      final api = SongsApi(
        client: MockClient(
          (_) async => http.Response(
            jsonEncode(response),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          ),
        ),
      );
      final store = MemoryStore()
        ..value = const Session(
          key: 'inline-fixture',
          mode: 's',
          folder: 'demo',
        );
      await tester.pumpWidget(
        SongsApp(api: api, store: store, uiStore: _Ui(scale)),
      );
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNothing);

      final menuRect = tester.getRect(find.byTooltip('Действия пространства'));
      final titleRect = tester.getRect(find.text('Моё пространство'));
      expect(
        menuRect.center.dy,
        inInclusiveRange(titleRect.top, titleRect.bottom),
      );
      if (find.byTooltip('Поиск песен').evaluate().isEmpty) {
        await tester.scrollUntilVisible(
          find.byTooltip('Поиск песен'),
          100,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await tester.ensureVisible(find.byTooltip('Поиск песен'));
      await tester.tap(find.byTooltip('Поиск песен'));
      await tester.pumpAndSettle();
      final search = tester.getRect(find.byType(TextField));
      final icon = tester.getRect(find.byTooltip('Поиск песен'));
      final sort = tester.getRect(find.byTooltip('Сортировка'));
      expect(search.right, lessThanOrEqualTo(icon.left));
      expect((search.center.dy - icon.center.dy).abs(), lessThan(4));
      expect((sort.center.dy - icon.center.dy).abs(), lessThan(4));
      await tester.enterText(find.byType(TextField), 'missing');
      await tester.pumpAndSettle();
      expect(find.text('Happy'), findsNothing);
      await tester.tap(find.byTooltip('Поиск песен'));
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNothing);
      expect(find.text('Песен пока нет или ничего не найдено.'), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      api.close();
    });
  }

  testWidgets(
    'pupil has a simple standalone metronome and collapsing never stops it',
    (tester) async {
      final native = FakeBackend();
      final metro = MetronomeController(backend: native, isTeacher: false);
      final api = SongsApi(
        client: MockClient(
          (_) async => http.Response(
            jsonEncode(library()),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          ),
        ),
      );
      final store = MemoryStore()
        ..value = const Session(
          key: 'pupil-metro-fixture',
          mode: 's',
          folder: 'demo',
        );
      await tester.pumpWidget(
        SongsApp(api: api, store: store, metronome: metro),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byType(MetronomeButton));
      await tester.pumpAndSettle();
      expect(find.text('Звук и ритм'), findsNothing);
      expect(find.byType(DropdownButtonFormField<String>), findsNothing);
      expect(find.text('Акцент на первую долю'), findsOneWidget);
      await tester.ensureVisible(find.text('Включить метроном'));
      await tester.tap(find.text('Включить метроном'));
      await tester.pumpAndSettle();
      expect(metro.isRunning, isTrue);
      await tester.ensureVisible(find.byTooltip('Свернуть настройки'));
      await tester.tap(find.byTooltip('Свернуть настройки'));
      await tester.pumpAndSettle();
      expect(metro.isRunning, isTrue);
      expect(native.stops, 0);
      await metro.stop();
      await tester.pumpWidget(const SizedBox());
      api.close();
      metro.dispose();
      await native.bus.close();
    },
  );

  testWidgets(
    'eclipse completes one full clockwise turn then rapid clicks continue forward',
    (tester) async {
      final settings = UiSettingsController(_Ui(1));
      await tester.pumpWidget(
        ListenableBuilder(
          listenable: settings,
          builder: (context, _) => MaterialApp(
            themeMode: settings.themeMode,
            theme: ThemeData.light(),
            darkTheme: ThemeData.dark(),
            home: UiSettingsScope(
              controller: settings,
              child: const Scaffold(body: EclipseThemeButton()),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      double phase() =>
          (tester
                      .widget<CustomPaint>(
                        find.byKey(const ValueKey('eclipse-scene')),
                      )
                      .painter!
                  as EclipseThemePainter)
              .progress;
      await tester.tap(find.byType(IconButton));
      await tester.pumpAndSettle();
      expect(phase(), 1);
      await tester.tap(find.byType(IconButton));
      await tester.pumpAndSettle();
      expect(phase(), 2);
      await tester.tap(find.byType(IconButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      final before = phase();
      await tester.tap(find.byType(IconButton));
      await tester.pump();
      expect(phase(), greaterThanOrEqualTo(before));
      await tester.pump(const Duration(milliseconds: 100));
      expect(phase(), greaterThan(before));
      await tester.pumpAndSettle();
      expect(phase(), 4);
      expect(settings.themeMode, ThemeMode.light);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      settings.dispose();
    },
  );

  testWidgets(
    'one persistent highlight moves between lines without replacing the text',
    (tester) async {
      final base = timedSong();
      final raw = Map<String, dynamic>.from(base.meta['timings'] as Map);
      raw['lines'] = [
        {'line': 0, 'seconds': 0, 'text': 'Первая'},
        {'line': 1, 'seconds': 10, 'text': 'Вторая строка'},
      ];
      final song = Song(
        key: base.key,
        title: base.title,
        variants: base.variants,
        lyricsFile: base.lyricsFile,
        meta: {'timings': raw},
      );
      Widget app(int seconds) => MaterialApp(
        home: Scaffold(
          body: TimedLyrics(
            song: song,
            text: 'Первая\nВторая строка',
            style: readingFonts['Книжный'],
            position: Duration(seconds: seconds),
            onSeek: (_, _) {},
          ),
        ),
      );
      await tester.pumpWidget(app(1));
      await tester.pumpAndSettle();
      final highlight = find.byKey(const ValueKey('timing-active-highlight'));
      final element = tester.element(highlight);
      final initial = tester.getRect(highlight);
      await tester.pumpWidget(app(11));
      await tester.pump();
      await tester.pump();
      expect(tester.element(highlight), same(element));
      await tester.pump(const Duration(milliseconds: 120));
      final middle = tester.getRect(highlight);
      await tester.pumpAndSettle();
      final end = tester.getRect(highlight);
      expect(middle.top, greaterThan(initial.top));
      expect(middle.top, lessThan(end.top));
      expect(find.byType(AnimatedOpacity), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
}
