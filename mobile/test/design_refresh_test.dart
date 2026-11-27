import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/metronome.dart';
import 'package:songs/player.dart';
import 'package:songs/ui_settings.dart';

import 'widget_test.dart' show MemoryStore, library;
import 'release_05_test.dart' show PreviewPlayer;

class _Ui implements UiSettingsStore {
  @override
  Future<double?> readScale() async => 1;
  @override
  Future<void> writeScale(double value) async {}
}

void main() {
  for (final teacher in [false, true]) {
    testWidgets(
      '${teacher ? 'teacher' : 'pupil'} personal song order persists and failed writes roll back',
      (tester) async {
        final response = library(role: teacher ? 'teacher' : 'student');
        final space = (response['students'] as List).first as Map;
        (space['files'] as List).add({
          'name': 'Zed -.mp3',
          'size': 123,
          'modified': '',
        });
        space['songOrder'] = ['zed', 'happy'];
        final writes = <Map>[];
        var fail = false;
        final api = SongsApi(
          client: MockClient((r) async {
            final body = jsonDecode(r.body) as Map;
            if (body['action'] == 'setSongOrder') {
              writes.add(body);
              if (fail) return http.Response('{}', 503);
              space['songOrder'] = body['order'];
              return http.Response(jsonEncode({'order': body['order']}), 200);
            }
            return http.Response(
              jsonEncode(response),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        );
        final store = MemoryStore()
          ..value = Session(
            key: 'design-fixture',
            mode: teacher ? 't' : 's',
            folder: 'demo',
          );
        await tester.pumpWidget(
          SongsApp(api: api, store: store, uiStore: _Ui()),
        );
        await tester.pumpAndSettle();
        expect(
          tester.getTopLeft(find.text('Zed')).dy,
          lessThan(tester.getTopLeft(find.text('Happy')).dy),
        );
        expect(find.byType(MetronomeButton), findsOneWidget);
        await tester.ensureVisible(find.byTooltip('Порядок песни').last);
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('Порядок песни').last);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Переместить выше'));
        await tester.pumpAndSettle();
        expect(writes.single['folder'], 'demo');
        expect(writes.single['order'], ['happy', 'zed']);
        expect(
          tester.getTopLeft(find.text('Happy')).dy,
          lessThan(tester.getTopLeft(find.text('Zed')).dy),
        );
        fail = true;
        await tester.ensureVisible(find.byTooltip('Порядок песни').last);
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('Порядок песни').last);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Переместить выше'));
        await tester.pumpAndSettle();
        expect(
          tester.getTopLeft(find.text('Happy')).dy,
          lessThan(tester.getTopLeft(find.text('Zed')).dy),
        );
        expect(find.textContaining('Порядок не сохранился'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
        api.close();
      },
    );
  }
  testWidgets(
    'waveform is the only seek control and track tools contain no metronome',
    (tester) async {
      final player = PreviewPlayer();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SongsPlayer(controller: player, onPitch: () {}),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byType(Slider), findsNothing);
      expect(
        find.byKey(const ValueKey('player-waveform-seek')),
        findsOneWidget,
      );
      expect(find.byTooltip('Метроном к записи'), findsNothing);
      await tester.tap(find.byTooltip('Работа с треком'));
      await tester.pumpAndSettle();
      expect(find.text('Метроном'), findsNothing);
      expect(find.text('Высота 0'), findsOneWidget);
      expect(find.text('Скорость 1.00×'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      player.dispose();
    },
  );
  testWidgets(
    'theme eclipse moves moon into foreground rather than swapping a static icon',
    (tester) async {
      final controller = UiSettingsController(_Ui());
      await tester.pumpWidget(
        ListenableBuilder(
          listenable: controller,
          builder: (context, _) => MaterialApp(
            themeMode: controller.themeMode,
            theme: ThemeData.light(),
            darkTheme: ThemeData.dark(),
            home: UiSettingsScope(
              controller: controller,
              child: const Scaffold(body: EclipseThemeButton()),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final scene = find.byKey(const ValueKey('eclipse-scene'));
      double phase() =>
          (tester.widget<CustomPaint>(scene).painter! as EclipseThemePainter)
              .progress;
      final before = phase();
      await tester.tap(find.byTooltip('Включить тёмную тему'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.pump(const Duration(milliseconds: 150));
      final during = phase();
      await tester.pumpAndSettle();
      final after = phase();
      expect(before, 0);
      expect(during, allOf(greaterThan(0), lessThan(1)));
      expect(after, 1);
      expect(controller.themeMode, ThemeMode.dark);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
    },
  );
}
