import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/ui_settings.dart';

import 'widget_test.dart' show MemoryStore, library;

class _Scale implements UiSettingsStore {
  _Scale(this.value);
  final double value;
  @override
  Future<double?> readScale() async => value;
  @override
  Future<void> writeScale(double value) async {}
}

void main() {
  test(
    'auto sorting leaves source and saved manual order intact, including е/ё',
    () {
      const a = Song(
        key: 'a',
        title: 'Еж',
        variants: [],
        modified: '2026-10-01T00:00:00Z',
      );
      const b = Song(
        key: 'b',
        title: 'Ёж',
        variants: [],
        modified: '2026-10-03T00:00:00Z',
      );
      const c = Song(
        key: 'c',
        title: 'Берег',
        variants: [],
        modified: '2026-10-02T00:00:00Z',
      );
      final source = [a, b, c], saved = ['b', 'a'];
      List<String> keys(String mode) => sortSongsForView(
        source,
        mode: mode,
        manualOrder: saved,
      ).map((song) => song.key).toList();
      expect(keys('alphabet'), ['c', 'a', 'b']);
      expect(keys('newest'), ['b', 'c', 'a']);
      expect(keys('manual'), ['b', 'a', 'c']);
      expect(source, [a, b, c]);
      expect(saved, ['b', 'a']);
    },
  );
  for (final scale in [1.0, 1.5]) {
    testWidgets(
      'three sorting modes restore manual order without writes at320px scale$scale',
      (tester) async {
        tester.view.physicalSize = const Size(320, 800);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final response = library();
        final space = (response['students'] as List).first as Map;
        for (final file in space['files'] as List) {
          file['modified'] = '2026-10-02T00:00:00Z';
        }
        (space['files'] as List).add({
          'name': 'Zed -.mp3',
          'size': 123,
          'modified': '2026-10-01T00:00:00Z',
        });
        space['songOrder'] = ['zed', 'happy'];
        var writes = 0;
        final api = SongsApi(
          client: MockClient((r) async {
            final body = jsonDecode(r.body) as Map;
            if (body['action'] == 'setSongOrder') writes++;
            return http.Response(
              jsonEncode(response),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        );
        final store = MemoryStore()
          ..value = const Session(
            key: 'sorting-fixture',
            mode: 's',
            folder: 'demo',
          );
        await tester.pumpWidget(
          SongsApp(api: api, store: store, uiStore: _Scale(scale)),
        );
        await tester.pumpAndSettle();
        Future<void> choose(String current, String label) async {
          final dropdown = find.byKey(ValueKey('song-sort-$current'));
          if (dropdown.evaluate().isEmpty) {
            await tester.scrollUntilVisible(
              dropdown,
              -150,
              scrollable: find.byType(Scrollable).first,
            );
          } else {
            await tester.ensureVisible(dropdown);
          }
          await tester.pumpAndSettle();
          await tester.tap(dropdown);
          await tester.pumpAndSettle();
          await tester.ensureVisible(find.text(label).last);
          await tester.pumpAndSettle();
          await tester.tap(find.text(label).last);
          await tester.pumpAndSettle();
        }

        Future<void> expectFirst(String first, String second) async {
          if (find.text(first).evaluate().isEmpty) {
            await tester.scrollUntilVisible(
              find.text(first),
              150,
              scrollable: find.byType(Scrollable).first,
            );
          } else {
            await tester.ensureVisible(find.text(first));
          }
          await tester.pumpAndSettle();
          expect(
            tester.getTopLeft(find.text(first)).dy,
            lessThan(tester.getTopLeft(find.text(second)).dy),
          );
        }

        await expectFirst('Zed', 'Happy');
        await choose('manual', 'Сначала новые');
        await expectFirst('Happy', 'Zed');
        expect(
          tester
              .widget<PopupMenuButton<String>>(
                find
                    .byWidgetPredicate(
                      (w) =>
                          w is PopupMenuButton<String> &&
                          w.tooltip == 'Порядок песни',
                    )
                    .first,
              )
              .enabled,
          false,
        );
        await choose('newest', 'По алфавиту');
        await expectFirst('Happy', 'Zed');
        await choose('alphabet', 'Мой порядок');
        await expectFirst('Zed', 'Happy');
        expect(
          tester
              .widget<PopupMenuButton<String>>(
                find
                    .byWidgetPredicate(
                      (w) =>
                          w is PopupMenuButton<String> &&
                          w.tooltip == 'Порядок песни',
                    )
                    .first,
              )
              .enabled,
          true,
        );
        expect(writes, 0);
        expect(space['songOrder'], ['zed', 'happy']);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
        api.close();
      },
    );
  }
}
