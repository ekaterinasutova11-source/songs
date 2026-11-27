import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/account.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';

import 'widget_test.dart' show MemoryStore, library;

const user = {
  'id': 'fixture-account',
  'email': 'fixture@example.test',
  'nickname': 'Ученик',
  'role': 'student',
};
http.Response json(
  Object value, [
  int status = 200,
  Map<String, String>? headers,
]) => http.Response(
  jsonEncode(value),
  status,
  headers: {'content-type': 'application/json; charset=utf-8', ...?headers},
);
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  managementTests();
  test(
    'secure account roundtrip sends Bearer and no legacy body key',
    () async {
      final session = Session.fromJson(
        Session.account('fixture-token', user).toJson(),
      );
      final api = SongsApi(
        client: MockClient((r) async {
          expect(r.headers['Authorization'], 'Bearer fixture-token');
          expect(jsonDecode(r.body).containsKey('key'), false);
          expect(r.body.contains('fixture-token'), false);
          return json({
            'role': 'student',
            'students': [],
            'account': user,
            'ownIds': [],
          });
        }),
      );
      expect((await api.library(session)).students, isEmpty);
    },
  );
  test('legacy isolation stays strict while account permits multiple granted individual spaces', () async {
    final result = library();
    (result['students'] as List).add({
      'id': 'other',
      'name': 'Other',
      'kind': 'individual',
      'files': [],
      'meta': {},
    });
    final api = SongsApi(client: MockClient((r) async => json(result)));
    await expectLater(
      api.library(const Session(key: 'legacy-key', mode: 's')),
      throwsA(isA<ApiFailure>().having((e) => e.status, 'status', 502)),
    );
    expect(
      (await api.library(Session.account('fixture-token', user)))
          .students
          .length,
      2,
    );
  });
  test('429 retains Retry-After and timeout is not an auth error', () async {
    final session = Session.account('fixture-token', user);
    final limited = SongsApi(
      client: MockClient((r) async => json({}, 429, {'retry-after': '27'})),
    );
    await expectLater(
      limited.library(session),
      throwsA(isA<ApiFailure>().having((e) => e.retryAfter, 'retryAfter', 27)),
    );
    final offline = SongsApi(
      client: MockClient((r) async => throw TimeoutException('fixture')),
    );
    await expectLater(
      offline.library(session),
      throwsA(isA<ApiFailure>().having((e) => e.status, 'status', 0)),
    );
  });
  test(
    'native handoff needs local PKCE, survives429 and consumes it on success',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      expect(
        NativeAccountAuth.challenge(verifier),
        'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      );
      var calls = 0;
      final api = SongsApi(
        client: MockClient((r) async {
          calls++;
          expect(jsonDecode(r.body)['codeVerifier'], verifier);
          return calls == 1
              ? json({}, 429, {'retry-after': '1'})
              : json({'sessionToken': 'fixture-token', 'user': user});
        }),
      );
      final auth = NativeAccountAuth(api, storage: storage);
      const url = 'https://sadzvuka.ru/auth/app?code=fixture-handoff-code';
      await expectLater(auth.exchange(url), throwsA(isA<ApiFailure>()));
      expect(calls, 0);
      await storage.write(
        key: NativeAccountAuth.pkceKey,
        value: jsonEncode({
          'verifier': verifier,
          'at': DateTime.now().millisecondsSinceEpoch,
        }),
      );
      await expectLater(auth.exchange(url), throwsA(isA<ApiFailure>()));
      expect(await storage.read(key: NativeAccountAuth.pkceKey), isNotNull);
      expect((await auth.exchange(url)).isAccount, true);
      expect(await storage.read(key: NativeAccountAuth.pkceKey), isNull);
      expect(
        NativeAccountAuth.handoffCode(
          'https://evil.test/auth/app?code=fixture-handoff-code',
        ),
        isNull,
      );
      expect(NativeAccountAuth.handoffCode('$url&code=duplicate'), isNull);
      expect(
        accountRoute('https://sadzvuka.ru/#/space/voice/song/song%20title')
            ?.song,
        'song title',
      );
      expect(
        accountRoute('https://sadzvuka.ru@evil.test/#/space/voice'),
        isNull,
      );
    },
  );
  test('upload guard accepts1GiB and rejects larger before reading', () {
    validateUploadSize(1073741824);
    expect(
      () => validateUploadSize(1073741825),
      throwsA(isA<ApiFailure>().having((e) => e.status, 'status', 413)),
    );
    expect(() => validateUploadSize(0), throwsA(isA<ApiFailure>()));
  });
  testWidgets('unconfigured providers never pretend to send email', (
    tester,
  ) async {
    final api = SongsApi(
      client: MockClient(
        (r) async => json({
          'capabilities': {'email': false, 'yandex': false},
        }),
      ),
    );
    await tester.pumpWidget(MaterialApp(home: AccountLoginPage(api: api)));
    await tester.pumpAndSettle();
    expect(find.textContaining('пока настраивается'), findsOneWidget);
    expect(find.text('Получить код'), findsNothing);
    expect(find.text('Войти с Яндекс ID'), findsNothing);
  });
  testWidgets(
    'email code survives429 and successful verification returns session',
    (tester) async {
      var attempts = 0;
      Session? received;
      final api = SongsApi(
        client: MockClient((r) async {
          if (r.method == 'GET') {
            return json({
              'capabilities': {'email': true, 'yandex': false},
            });
          }
          if (r.url.path.endsWith('/start')) {
            expect(jsonDecode(r.body)['nickname'], 'Лена');
            return json({'challengeId': 'fixture-challenge'});
          }
          if (++attempts == 1) return json({}, 429, {'retry-after': '9'});
          return json({'sessionToken': 'fixture-token', 'user': user});
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () async {
                  received = await Navigator.push<Session>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => AccountLoginPage(api: api),
                    ),
                  );
                },
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextField, 'Как к вам обращаться'),
        'Лена',
      );
      await tester.enterText(
        find.widgetWithText(TextField, 'Электронная почта'),
        'fixture@example.test',
      );
      await tester.tap(find.text('Получить код'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextField, 'Код из письма'),
        '123456',
      );
      await tester.ensureVisible(find.text('Войти'));
      await tester.tap(find.text('Войти'));
      await tester.pumpAndSettle();
      expect(find.textContaining('через 9 с.'), findsOneWidget);
      expect(find.text('123456'), findsOneWidget);
      await tester.tap(find.text('Войти'));
      await tester.pumpAndSettle();
      expect(received?.isAccount, true);
    },
  );
  testWidgets(
    'empty account waits for teacher and429 refresh does not clear session',
    (tester) async {
      var limited = false;
      final store = MemoryStore()
        ..value = Session.account('fixture-token', user);
      final api = SongsApi(
        client: MockClient(
          (r) async => limited
              ? json({}, 429, {'retry-after': '5'})
              : json({
                  'role': 'student',
                  'students': [],
                  'ownIds': [],
                  'account': user,
                }),
        ),
      );
      await tester.pumpWidget(SongsApp(api: api, store: store));
      await tester.pumpAndSettle();
      expect(find.text('Ваш аккаунт готов'), findsOneWidget);
      limited = true;
      await tester.tap(find.byTooltip('Обновить материалы'));
      await tester.pumpAndSettle();
      expect(store.value?.sessionToken, 'fixture-token');
      expect(find.text('Ваш аккаунт готов'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

// Additional management scenarios use synthetic accounts only.
void managementTests() {
  testWidgets(
    'teacher without MFA has no Authenticator control and can bind explicit spaces',
    (tester) async {
      final teacher = Session.account('teacher-fixture', {
        ...user,
        'role': 'teacher',
        'nickname': 'Учитель',
      });
      Map? binding;
      final api = SongsApi(
        client: MockClient((r) async {
          if (r.url.path == '/auth/sessions') return json({'sessions': []});
          final body = jsonDecode(r.body) as Map;
          expect(r.headers['Authorization'], 'Bearer teacher-fixture');
          if (body['action'] == 'bindAccountSpaces') {
            binding = body;
            return json({'ok': true});
          }
          return json({
            'accounts': [
              {
                'id': 'verified-student',
                'nickname': 'Катя',
                'email': 'fixture@example.test',
                'role': 'student',
                'folderIds': [],
              },
            ],
          });
        }),
      );
      final space = Student.fromJson({
        'id': 'demo',
        'name': 'Учебное пространство',
        'kind': 'individual',
        'files': [],
        'meta': {},
      });
      await tester.pumpWidget(
        MaterialApp(
          home: AccountProfilePage(
            api: api,
            session: teacher,
            spaces: [space],
            onSession: (_) async {},
            onLogout: () async {},
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Двухэтапная защита'), findsNothing);
      expect(find.text('Преподаватель'), findsOneWidget);
      await tester.ensureVisible(find.text('Катя'));
      await tester.tap(find.text('Катя'));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(CheckboxListTile));
      await tester.tap(find.text('Сохранить доступ'));
      await tester.pumpAndSettle();
      expect(binding?['accountId'], 'verified-student');
      expect(binding?['folderIds'], ['demo']);
      expect(binding?.containsKey('key'), false);
    },
  );
  testWidgets('pupil revokes own device without teacher management controls', (
    tester,
  ) async {
    var revoked = false;
    final api = SongsApi(
      client: MockClient((r) async {
        if (r.url.path.endsWith('/revoke')) {
          expect(jsonDecode(r.body)['sessionId'], 'device-fixture');
          revoked = true;
          return json({'ok': true});
        }
        return json({
          'sessions': revoked
              ? []
              : [
                  {
                    'id': 'device-fixture',
                    'client': 'native',
                    'created': 0,
                    'expires': 1,
                    'current': false,
                  },
                ],
        });
      }),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: AccountProfilePage(
          api: api,
          session: Session.account('fixture-token', user),
          spaces: const [],
          onSession: (_) async {},
          onLogout: () async {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Доступ учеников'), findsNothing);
    await tester.tap(find.text('Завершить'));
    await tester.pumpAndSettle();
    expect(revoked, true);
  });
}
