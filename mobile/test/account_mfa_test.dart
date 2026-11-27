import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/account.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';
import 'package:songs/metronome.dart';

import 'metronome_test.dart' show FakeBackend;

import 'package:songs/space_links.dart';

import 'widget_test.dart' show MemoryStore;

const teacher = {
  'id': 'fixture-owner',
  'nickname': 'Учитель',
  'role': 'teacher',
  'email': 'owner@example.test',
};
http.Response json(Object value, [int status = 200]) => http.Response(
  jsonEncode(value),
  status,
  headers: {'content-type': 'application/json; charset=utf-8'},
);
void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  final secureStates = <bool>[];
  setUp(() {
    secureStates.clear();
    binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SpaceLinks.channel,
      (call) async {
        if (call.method == 'secureScreen') {
          secureStates.add(call.arguments as bool);
        }
        return null;
      },
    );
  });
  tearDown(
    () => binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SpaceLinks.channel,
      null,
    ),
  );
  test(
    'overlapping sensitive routes keep screenshots blocked until both close',
    () async {
      await SpaceLinks.instance.secureScreen(true);
      await SpaceLinks.instance.secureScreen(true);
      await SpaceLinks.instance.secureScreen(false);
      expect(secureStates.last, true);
      await SpaceLinks.instance.secureScreen(false);
      expect(secureStates.last, false);
    },
  );
  testWidgets(
    'partial teacher cannot load library; enrollment requires recovery acknowledgment',
    (tester) async {
      final store = MemoryStore()
        ..value = Session.account(
          'partial-fixture',
          teacher,
          mfaRequired: true,
        );
      var libraryCalls = 0;
      final codes = List.generate(10, (i) => 'fixture-recovery-$i');
      final api = SongsApi(
        client: MockClient((r) async {
          if (r.url.path == '/auth/session') {
            return json({
              'authenticated': true,
              'user': teacher,
              'mfaEnabled': false,
              'mfaRequired': true,
            });
          }
          if (r.url.path == '/auth/mfa/setup') {
            return json({
              'secret': 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
              'otpauthUri': 'otpauth://fixture',
            });
          }
          if (r.url.path == '/auth/mfa/confirm') {
            return json({
              'sessionToken': 'confirmed-fixture',
              'user': teacher,
              'mfaEnabled': true,
              'mfaRequired': false,
              'recoveryCodes': codes,
            });
          }
          libraryCalls++;
          expect(r.headers['Authorization'], 'Bearer confirmed-fixture');
          return json({'role': 'teacher', 'students': []});
        }),
      );
      await tester.pumpWidget(
        SongsApp(
          api: api,
          store: store,
          metronome: MetronomeController(
            isTeacher: true,
            backend: FakeBackend(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(libraryCalls, 0);
      await tester.tap(find.text('Подтвердить защищённый вход'));
      await tester.pumpAndSettle();
      expect(secureStates.contains(true), true);
      await tester.tap(find.text('Получить ключ настройки'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '123456');
      await tester.ensureVisible(find.text('Подтвердить'));
      await tester.tap(find.text('Подтвердить'));
      await tester.pumpAndSettle();
      expect(find.text('Сохраните коды восстановления'), findsOneWidget);
      expect(libraryCalls, 0);
      await tester.ensureVisible(find.byType(CheckboxListTile));
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Продолжить'));
      await tester.tap(find.text('Продолжить'));
      await tester.pumpAndSettle();
      expect(store.value?.sessionToken, 'confirmed-fixture');
      expect(libraryCalls, 1);
      expect(store.value?.mfaRequired, false);
      expect(secureStates.last, false);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'recovery code verifies via Bearer request and rotates native token',
    (tester) async {
      Session? received;
      final api = SongsApi(
        client: MockClient((r) async {
          expect(r.url.path, '/auth/mfa/verify');
          expect(r.headers['Authorization'], 'Bearer partial-fixture');
          expect(jsonDecode(r.body), {'code': 'fixture-one-use'});
          return json({
            'sessionToken': 'rotated-fixture',
            'user': teacher,
            'mfaEnabled': true,
            'mfaRequired': false,
          });
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                received = await Navigator.push<Session>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => AccountMfaPage(
                      api: api,
                      session: Session.account(
                        'partial-fixture',
                        teacher,
                        mfaEnabled: true,
                        mfaRequired: true,
                      ),
                    ),
                  ),
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'fixture-one-use');
      await tester.tap(find.text('Подтвердить'));
      await tester.pumpAndSettle();
      expect(received?.sessionToken, 'rotated-fixture');
      expect(received?.mfaEnabled, true);
      expect(received?.mfaRequired, false);
    },
  );
  test(
    'server-required MFA is not mistaken for legacy invalid access',
    () async {
      final api = SongsApi(
        client: MockClient((r) async => json({'code': 'MFA_REQUIRED'}, 403)),
      );
      await expectLater(
        api.library(Session.account('partial-fixture', teacher)),
        throwsA(
          isA<ApiFailure>().having((e) => e.code, 'code', 'MFA_REQUIRED'),
        ),
      );
    },
  );
  testWidgets(
    'wrong MFA code stays on verification page and accepts a corrected code',
    (tester) async {
      var attempts = 0;
      Session? received;
      final api = SongsApi(
        client: MockClient((request) async {
          expect(request.headers['Authorization'], 'Bearer partial-fixture');
          expect(request.url.path, '/auth/mfa/verify');
          if (++attempts == 1) return json({'code': 'MFA_INVALID'}, 403);
          expect(jsonDecode(request.body)['code'], 'fixture-corrected');
          return json({
            'sessionToken': 'corrected-fixture',
            'user': teacher,
            'mfaEnabled': true,
            'mfaRequired': false,
          });
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                received = await Navigator.push<Session>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => AccountMfaPage(
                      api: api,
                      session: Session.account(
                        'partial-fixture',
                        teacher,
                        mfaEnabled: true,
                        mfaRequired: true,
                      ),
                    ),
                  ),
                );
              },
              child: const Text('Open'),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'fixture-wrong');
      await tester.tap(find.text('Подтвердить'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Код не подошёл'), findsOneWidget);
      expect(find.textContaining('Доступ закрыт'), findsNothing);
      expect(received, isNull);
      expect(find.text('fixture-wrong'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'fixture-corrected');
      await tester.tap(find.text('Подтвердить'));
      await tester.pumpAndSettle();
      expect(received?.sessionToken, 'corrected-fixture');
    },
  );
}
