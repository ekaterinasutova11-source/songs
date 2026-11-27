import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';
import 'package:songs/main.dart';

import 'widget_test.dart' show MemoryStore;

class AccountStore extends MemoryStore implements PersonalSessionStore {
  final accounts = <Session>[];
  Completer<void>? writeGate, targetGate, targetClearGate;
  Session? target;
  @override
  Future<List<Session>> readPersonalAccounts() async => List.of(accounts);
  @override
  Future<void> rememberPersonal(Session s) async {
    await writeGate?.future;
    accounts.removeWhere((a) => a.key == s.key);
    accounts.insert(0, s);
  }

  @override
  Future<Session?> readGroupTarget() async => target;
  @override
  Future<void> saveGroupTarget(Session? s) async {
    await targetGate?.future;
    if (s == null) await targetClearGate?.future;
    target = s;
  }

  @override
  Future<void> clear() async {
    await super.clear();
    accounts.clear();
    target = null;
  }
}

http.Response baseResponse(String key) => http.Response(
  jsonEncode({
    'role': 'student',
    'ownId': key,
    'students': [
      {
        'id': key,
        'name': key == 'personal-member' ? 'Первый кабинет' : 'Второй кабинет',
        'kind': 'individual',
        'files': [],
        'meta': {},
      },
    ],
  }),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);
void main() {
  setUp(() {});

  SongsApi fixture(List<String> calls) => SongsApi(
    client: MockClient((r) async {
      final k = jsonDecode(r.body)['key'] as String;
      calls.add(k);
      if (k == 'legacy-group') {
        return http.Response(
          jsonEncode({
            'code': 'PERSONAL_ACCESS_REQUIRED',
            'spaceId': 'shared-duet',
          }),
          403,
        );
      }
      return http.Response(
        jsonEncode({
          'role': 'student',
          'ownId': k,
          'students': [
            {
              'id': k,
              'name': 'Мои песни',
              'kind': 'individual',
              'files': [],
              'meta': {},
            },
            if (k == 'personal-member')
              {
                'id': 'shared-duet',
                'name': 'Наш дуэт',
                'kind': 'duet',
                'files': [],
                'meta': {},
              },
            if (k == 'personal-member')
              {
                'id': 'ensemble',
                'name': 'Ансамбль',
                'kind': 'ensemble',
                'files': [],
                'meta': {},
              },
          ],
        }),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }),
  );
  Future<void> login(WidgetTester t, String key) async {
    await t.enterText(find.byType(TextField), 'https://sadzvuka.ru/#/s/$key');
    await t.ensureVisible(find.text('Открыть мои материалы'));
    await t.tap(find.text('Открыть мои материалы'));
    await t.pumpAndSettle();
  }

  testWidgets(
    'legacy group uses authorized saved member, preserves other identities, logout forgets all',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'legacy-group', mode: 's');
      s.accounts.addAll([
        const Session(key: 'personal-other', mode: 's'),
        const Session(key: 'personal-member', mode: 's'),
      ]);
      final calls = <String>[];
      final api = fixture(calls);
      await t.pumpWidget(SongsApp(api: api, store: s));
      await t.pumpAndSettle();
      expect(calls.take(3), [
        'legacy-group',
        'personal-other',
        'personal-member',
      ]);
      expect(find.text('Наш дуэт'), findsWidgets);
      expect(s.value?.key, 'personal-member');
      expect(s.accounts.length, 2);
      expect(s.target, isNull);
      await t.tap(find.byTooltip('Выйти'));
      await t.pumpAndSettle();
      expect(s.accounts, isEmpty);
      expect(s.value, isNull);
      expect(s.target, isNull);
      await login(t, 'legacy-group');
      expect(find.textContaining('После входа вернёмся'), findsOneWidget);
      expect(find.text('Наш дуэт'), findsNothing);
      await t.pumpWidget(const SizedBox());
      api.close();
    },
  );
  testWidgets(
    'pending group survives missing login then opens through personal membership',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'legacy-group', mode: 's');
      final api = fixture([]);
      await t.pumpWidget(SongsApp(api: api, store: s));
      await t.pumpAndSettle();
      expect(s.target?.folder, 'shared-duet');
      expect(s.accounts, isEmpty);
      await login(t, 'personal-member');
      expect(find.text('Наш дуэт'), findsWidgets);
      expect(s.target, isNull);
      expect(s.value?.key, 'personal-member');
      expect(s.accounts.single.key, 'personal-member');
      await t.pumpWidget(const SizedBox());
      api.close();
    },
  );
  testWidgets('personal nonmember cannot open pending group', (t) async {
    final s = AccountStore()
      ..value = const Session(key: 'legacy-group', mode: 's');
    final api = fixture([]);
    await t.pumpWidget(SongsApp(api: api, store: s));
    await t.pumpAndSettle();
    await login(t, 'personal-other');
    expect(
      find.textContaining('нет доступа к выбранной группе'),
      findsOneWidget,
    );
    expect(find.text('Наш дуэт'), findsNothing);
    expect(s.target?.folder, 'shared-duet');
    await t.pumpWidget(const SizedBox());
    api.close();
  });
  testWidgets(
    'switch identity while old refresh is pending never wedges new account',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'personal-member', mode: 's');
      s.accounts.add(
        const Session(key: 'personal-other', mode: 's', label: 'Другой вход'),
      );
      final delayed = Completer<http.Response>();
      var firstReads = 0;
      var newReads = 0;
      final base = fixture([]);
      final api = SongsApi(
        client: MockClient((r) async {
          final key = jsonDecode(r.body)['key'];
          if (key == 'personal-member' && ++firstReads == 2) {
            return delayed.future;
          }
          if (key == 'personal-other') newReads++;
          return baseResponse(key as String);
        }),
      );
      await t.pumpWidget(SongsApp(api: api, store: s));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('Обновить материалы'));
      await t.pump();
      await t.tap(find.text('Личные входы'));
      await t.pumpAndSettle();
      await t.tap(find.text('Другой вход'));
      await t.pumpAndSettle();
      expect(s.value?.key, 'personal-other');
      expect(newReads, 1);
      delayed.complete(baseResponse('personal-member'));
      await t.pumpAndSettle();
      expect(s.value?.key, 'personal-other');
      await t.tap(find.byTooltip('Обновить материалы'));
      await t.pumpAndSettle();
      expect(newReads, 2);
      await t.pumpWidget(const SizedBox());
      api.close();
      base.close();
    },
  );
  testWidgets(
    'logout queued after pending personal write cannot resurrect saved access',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'personal-member', mode: 's');
      final api = fixture([]);
      await t.pumpWidget(SongsApp(api: api, store: s));
      await t.pumpAndSettle();
      s.writeGate = Completer<void>();
      await t.tap(find.byTooltip('Обновить материалы'));
      await t.pump();
      await t.tap(find.byTooltip('Выйти'));
      await t.pump();
      s.writeGate!.complete();
      await t.pumpAndSettle();
      expect(s.accounts, isEmpty);
      expect(s.value, isNull);
      expect(s.target, isNull);
      await t.pumpWidget(const SizedBox());
      api.close();
    },
  );
  testWidgets(
    'logout queued after pending group target write forgets the target',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'legacy-group', mode: 's')
        ..targetGate = Completer<void>();
      final api = fixture([]);
      await t.pumpWidget(SongsApp(api: api, store: s));
      await t.pump();
      await t.pump();
      await t.tap(find.byTooltip('Выйти'));
      await t.pump();
      s.targetGate!.complete();
      await t.pumpAndSettle();
      expect(s.accounts, isEmpty);
      expect(s.value, isNull);
      expect(s.target, isNull);
      await t.pumpWidget(const SizedBox());
      api.close();
    },
  );
  testWidgets(
    'logout during pending group-target clear cannot restore previous group UI',
    (t) async {
      final s = AccountStore()
        ..value = const Session(key: 'legacy-group', mode: 's')
        ..targetClearGate = Completer<void>();
      s.accounts.add(const Session(key: 'personal-member', mode: 's'));
      final api = fixture([]);
      await t.pumpWidget(SongsApp(api: api, store: s));
      for (var i = 0; i < 8; i++) {
        await t.pump();
      }
      await t.tap(find.byTooltip('Выйти'));
      await t.pump();
      s.targetClearGate!.complete();
      await t.pumpAndSettle();
      expect(s.value, isNull);
      expect(s.accounts, isEmpty);
      expect(s.target, isNull);
      expect(find.text('Личная ссылка'), findsOneWidget);
      expect(find.text('Наш дуэт'), findsNothing);
      await t.pumpWidget(const SizedBox());
      api.close();
    },
  );
}
