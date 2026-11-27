import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/ui_settings.dart';
import 'package:songs/garden_select.dart';

import 'widget_test.dart' show MemoryStore, library;
import 'release_05_test.dart' show PreviewPlayer;

class ScaleStore implements UiSettingsStore {
  ScaleStore(this.value);
  double value;
  @override
  Future<double?> readScale() async => value;
  @override
  Future<void> writeScale(double value) async => this.value = value;
}

class LayoutPlayer extends PreviewPlayer {
  @override
  String? get playingFolderId => 'demo';
  @override
  String? get playingFileName => 'Happy -.mp3';
  LayoutPlayer() {
    playingSongKey = 'happy';
    sourceFileName = 'Happy -.mp3';
  }
}

SongsApi fixture({
  bool teacher = true,
  void Function(Map<String, dynamic>)? onEdit,
}) {
  final response = library(role: teacher ? 'teacher' : 'student');
  final meta = (response['students'] as List).first['meta']['happy'] as Map;
  meta['author'] = 'Исходный автор';
  return SongsApi(
    client: MockClient((request) async {
      if (request.url.path == '/media') {
        return http.Response(
          'First line\nSecond line',
          200,
          headers: {'content-type': 'text/plain; charset=utf-8'},
        );
      }
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      if (body['action'] == 'url') {
        return http.Response(
          jsonEncode({
            'href': 'https://sadzvuka.ru/media?token=fixture-ticket',
          }),
          200,
        );
      }
      if (body['action'] == 'waveform') {
        return http.Response(
          jsonEncode({
            'peaks': [.2, .6],
            'duration': 180,
            'tempo': {'bpm': 120},
            'tonality': {'tonic': 0, 'mode': 'major'},
          }),
          200,
        );
      }
      if (body['action'] == 'editSong') {
        onEdit?.call(body);
        for (final entry in (body['patch'] as Map? ?? {}).entries) {
          meta[entry.key] = entry.value;
        }
        return http.Response('{}', 200);
      }
      return http.Response(
        jsonEncode(response),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }),
  );
}

void main() {
  const sizes = [
    Size(320, 700),
    Size(390, 844),
    Size(600, 960),
    Size(844, 1100),
    Size(1024, 1366),
  ];
  for (final portrait in sizes) {
    for (final size in [portrait, Size(portrait.height, portrait.width)]) {
      for (final scale in UiSettingsController.options) {
        testWidgets(
          '${size.width}x${size.height} scale $scale keeps bottom player and navigation reachable',
          (tester) async {
            tester.view.physicalSize = size;
            tester.view.devicePixelRatio = 1;
            tester.view.padding = const FakeViewPadding(top: 24, bottom: 34);
            tester.view.viewPadding = const FakeViewPadding(
              top: 24,
              bottom: 34,
            );
            addTearDown(tester.view.resetPhysicalSize);
            addTearDown(tester.view.resetDevicePixelRatio);
            addTearDown(tester.view.resetPadding);
            addTearDown(tester.view.resetViewPadding);
            final api = fixture();
            final store = MemoryStore()
              ..value = const Session(
                key: 'layout-fixture-key',
                mode: 't',
                folder: 'demo',
                song: 'happy',
              );
            final player = LayoutPlayer();
            await tester.pumpWidget(
              SongsApp(
                api: api,
                store: store,
                uiStore: ScaleStore(scale),
                player: player,
              ),
            );
            await tester.pumpAndSettle();
            final frame = find.byKey(const ValueKey('player-sheet-frame'));
            expect(frame, findsOneWidget);
            expect(tester.getRect(frame).bottom, closeTo(size.height, 1));
            final back = find.byType(BackButton);
            expect(back, findsOneWidget);
            expect(tester.getRect(back).top, greaterThanOrEqualTo(23));
            final play = find.byTooltip('Пауза');
            expect(play, findsOneWidget);
            expect(tester.getSize(play).width, greaterThanOrEqualTo(44));
            expect(tester.getSize(play).height, greaterThanOrEqualTo(44));
            expect(
              tester.getRect(play).bottom,
              lessThanOrEqualTo(size.height - 33),
            );
            expect(tester.takeException(), isNull);
            player.expand();
            await tester.pumpAndSettle();
            expect(tester.getRect(frame).bottom, closeTo(size.height, 1));
            expect(
              tester.getRect(play).bottom,
              lessThanOrEqualTo(size.height - 33),
            );
            expect(tester.takeException(), isNull);
            await player.hideToHandle();
            await tester.pumpAndSettle();
            expect(tester.getRect(frame).bottom, closeTo(size.height, 1));
            final handle = find.byKey(const ValueKey('player-sheet-handle'));
            expect(
              tester.getRect(handle).bottom,
              lessThanOrEqualTo(size.height - 33),
            );
            expect(tester.getSize(handle).height, greaterThan(20));
            await tester.pumpWidget(const SizedBox());
            api.close();
          },
        );
      }
    }
  }
  for (final teacher in [false, true]) {
    testWidgets(
      '${teacher ? 'teacher' : 'pupil'} edits author while unrelated fields are preserved',
      (tester) async {
        tester.view.physicalSize = const Size(390, 1000);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        Map<String, dynamic>? edit;
        final api = fixture(teacher: teacher, onEdit: (body) => edit = body);
        final store = MemoryStore()
          ..value = Session(
            key: 'author-fixture-key',
            mode: teacher ? 't' : 's',
            folder: 'demo',
            song: 'happy',
          );
        await tester.pumpWidget(
          SongsApp(api: api, store: store, uiStore: ScaleStore(1)),
        );
        await tester.pumpAndSettle();
        expect(find.text('Автор — Исходный автор'), findsOneWidget);
        await tester.tap(find.text('Изменить'));
        await tester.pumpAndSettle();
        await tester.tap(
          find.text(
            teacher ? 'Название, перевод и заметки' : 'Перевод и заметки',
          ),
        );
        await tester.pumpAndSettle();
        await tester.enterText(
          find.widgetWithText(TextField, 'Автор'),
          'Новый автор',
        );
        await tester.tap(find.text('Готово'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Сохранить'));
        await tester.pumpAndSettle();
        expect(edit?['patch'], {'author': 'Новый автор'});
        expect(edit?['expectedPatch'], {'author': 'Исходный автор'});
        expect(
          find.text('Автор — Новый автор'),
          findsOneWidget,
          reason: tester
              .widgetList<Text>(find.byType(Text))
              .map((w) => w.data)
              .join('|'),
        );
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
        api.close();
      },
    );
  }
  for (final size in [const Size(320, 700), const Size(844, 390)]) {
    for (final scale in UiSettingsController.options) {
      testWidgets(
        'editor ${size.width}x${size.height} $scale keeps back and metadata accessible with keyboard',
        (tester) async {
          tester.view.physicalSize = size;
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          addTearDown(tester.view.resetViewInsets);
          final api = fixture();
          final store = MemoryStore()
            ..value = const Session(
              key: 'keyboard-fixture-key',
              mode: 't',
              folder: 'demo',
              song: 'happy',
            );
          await tester.pumpWidget(
            SongsApp(api: api, store: store, uiStore: ScaleStore(scale)),
          );
          await tester.pumpAndSettle();
          await tester.scrollUntilVisible(
            find.text('Изменить'),
            100,
            scrollable: find.byType(Scrollable).first,
          );
          final scroll = tester
              .state<ScrollableState>(find.byType(Scrollable).first)
              .position;
          final target = tester.renderObject(find.text('Изменить'));
          await scroll.ensureVisible(target, alignment: .35);
          await tester.pumpAndSettle();
          await tester.tap(find.text('Изменить').hitTestable());
          await tester.pumpAndSettle();
          expect(
            find.text('Изменить песню'),
            findsOneWidget,
            reason: tester
                .widgetList<Text>(find.byType(Text))
                .map((w) => w.data)
                .join('|'),
          );
          await tester.tap(find.text('Название, перевод и заметки'));
          await tester.pumpAndSettle();
          tester.view.viewInsets = FakeViewPadding(bottom: size.height * .45);
          await tester.pumpAndSettle();
          final dialog = find.byType(Dialog);
          final back = find.descendant(
            of: dialog,
            matching: find.byTooltip('Назад'),
          );
          expect(back, findsOneWidget);
          expect(tester.getRect(back).bottom, lessThan(size.height * .55));
          expect(tester.takeException(), isNull);
          await tester.tap(back);
          await tester.pumpAndSettle();
          expect(find.byType(BackButton), findsOneWidget);
          expect(tester.takeException(), isNull);
          await tester.pumpWidget(const SizedBox());
          api.close();
        },
      );
    }
  }
  testWidgets(
    'garden select handles long labels and keyboard on a narrow viewport',
    (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      tester.view.viewInsets = const FakeViewPadding(bottom: 240);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetViewInsets);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SafeArea(
              child: ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  GardenSelect<String>(
                    initialValue: 'one',
                    decoration: const InputDecoration(
                      labelText: 'Шрифт текста',
                    ),
                    items: const [
                      DropdownMenuItem(
                        value: 'one',
                        child: Text('Очень длинное название выбранного шрифта'),
                      ),
                      DropdownMenuItem(value: 'two', child: Text('Просторный')),
                    ],
                    onChanged: (_) {},
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.byIcon(Icons.keyboard_arrow_down_rounded));
      await tester.pumpAndSettle();
      expect(find.text('Просторный'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
