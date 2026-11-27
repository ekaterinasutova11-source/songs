import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/song_editor.dart';

import 'widget_test.dart' show MemoryStore, library;

void main() {
  for (final teacher in [false, true]) {
    testWidgets(
      '${teacher ? 'teacher' : 'pupil'} file controls match server roles while text tools remain available',
      (tester) async {
        tester.view.physicalSize = const Size(390, 1600);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final actions = <String>[];
        final store = MemoryStore()
          ..value = Session(
            key: 'synthetic-role-key',
            mode: teacher ? 't' : 's',
            folder: 'demo',
          );
        final response = library(role: teacher ? 'teacher' : 'student')
          ..['ownId'] = 'demo';
        (response['students'] as List).first['files'].add({
          'name': 'Happy.pdf',
          'size': 12,
          'modified': '',
        });
        final api = SongsApi(
          client: MockClient((request) async {
            if (request.url.path == '/media') {
              return http.Response(
                'First line\nSecond line',
                200,
                headers: {'content-type': 'text/plain; charset=utf-8'},
              );
            }
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            actions.add(body['action'] as String);
            if (body['action'] == 'url') {
              return http.Response(
                jsonEncode({
                  'href':
                      'https://sadzvuka.ru/media?token=synthetic-role-ticket',
                }),
                200,
              );
            }
            return http.Response(
              jsonEncode(response),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        );
        await tester.pumpWidget(SongsApp(api: api, store: store));
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('Действия пространства'));
        await tester.pumpAndSettle();
        expect(
          find.text('Добавить песню'),
          teacher ? findsOneWidget : findsNothing,
        );
        await tester.tapAt(const Offset(5, 5));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Happy'));
        await tester.pumpAndSettle();
        expect(
          find.text('Добавить дорожку'),
          teacher ? findsOneWidget : findsNothing,
        );
        expect(
          find.text('Добавить PDF'),
          teacher ? findsOneWidget : findsNothing,
        );
        expect(
          find.byTooltip('Действия с дорожкой'),
          teacher ? findsNWidgets(2) : findsNothing,
        );
        expect(find.text('Изменить'), findsOneWidget);
        expect(find.text('Таймкоды'), findsOneWidget);
        expect(find.byTooltip('Скачать PDF'), findsOneWidget);
        expect(
          find.byTooltip('Удалить PDF'),
          teacher ? findsOneWidget : findsNothing,
        );
        expect(find.byTooltip('Поделиться пространством'), findsOneWidget);
        await tester.tap(find.text('Изменить'));
        await tester.pumpAndSettle();
        expect(find.byType(SongEditorPage), findsOneWidget);
        final metadata = teacher
            ? 'Название, перевод и заметки'
            : 'Перевод и заметки';
        await tester.tap(find.text(metadata));
        await tester.pumpAndSettle();
        expect(find.widgetWithText(TextField, 'Заметки'), findsOneWidget);
        final titleField = tester.widget<TextField>(
          find.widgetWithText(TextField, 'Название'),
        );
        expect(titleField.readOnly, !teacher);
        expect(find.text('Текст и оформление перевода'), findsOneWidget);
        expect(
          actions.every((a) => a == 'library' || a == 'url' || a == 'waveform'),
          isTrue,
        );
        await tester.pumpWidget(const SizedBox());
        api.close();
      },
    );
  }
}
