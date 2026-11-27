import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'data.dart';
import 'space_links.dart';

/// Public routes never establish an identity or grant access.
({String folder, String? song})? accountRoute(String value) {
  final uri = Uri.tryParse(value);
  if (uri == null ||
      uri.scheme != 'https' ||
      !{'sadzvuka.ru', 'www.sadzvuka.ru'}.contains(uri.host) ||
      uri.userInfo.isNotEmpty ||
      (uri.hasPort && uri.port != 443) ||
      uri.path != '/' ||
      uri.query.isNotEmpty) {
    return null;
  }
  final match = RegExp(r'^/?space/([^/]+)(?:/song/([^/]+))?$')
      .firstMatch(uri.fragment);
  if (match == null) return null;
  try {
    return (
      folder: Uri.decodeComponent(match[1]!),
      song: match[2] == null ? null : Uri.decodeComponent(match[2]!),
    );
  } catch (_) {
    return null;
  }
}

class NativeAccountAuth {
  NativeAccountAuth(this.api, {FlutterSecureStorage? storage})
    : storage = storage ?? const FlutterSecureStorage();
  final SongsApi api;
  final FlutterSecureStorage storage;
  static const pkceKey = 'songs.auth.pkce.v1';
  static String challenge(String verifier) => base64Url
      .encode(sha256.convert(ascii.encode(verifier)).bytes)
      .replaceAll('=', '');
  Future<void> startYandex() async {
    final random = Random.secure();
    final verifier = base64Url
        .encode(List.generate(32, (_) => random.nextInt(256)))
        .replaceAll('=', '');
    await storage.write(
      key: pkceKey,
      value: jsonEncode({
        'verifier': verifier,
        'at': DateTime.now().millisecondsSinceEpoch,
      }),
    );
    await SpaceLinks.instance.openBrowser(
      Uri.parse('$serverOrigin/auth/yandex/start')
          .replace(
            queryParameters: {
              'client': 'native',
              'codeChallenge': challenge(verifier),
            },
          )
          .toString(),
    );
  }

  static String? handoffCode(String value) {
    final uri = Uri.tryParse(value);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host != 'sadzvuka.ru' ||
        uri.userInfo.isNotEmpty ||
        (uri.hasPort && uri.port != 443) ||
        uri.path != '/auth/app' ||
        uri.fragment.isNotEmpty ||
        uri.queryParametersAll.length != 1 ||
        uri.queryParametersAll['code']?.length != 1) {
      return null;
    }
    final code = uri.queryParameters['code'];
    return code != null && RegExp(r'^[A-Za-z0-9_-]{16,512}$').hasMatch(code)
        ? code
        : null;
  }

  Future<Session> exchange(String value) async {
    final code = handoffCode(value);
    final saved = await storage.read(key: pkceKey);
    if (code == null || saved == null) {
      throw const ApiFailure(
        400,
        'Вход не был начат на этом устройстве. Попробуйте снова.',
      );
    }
    final state = jsonDecode(saved) as Map;
    final age =
        DateTime.now().millisecondsSinceEpoch - (state['at'] as num).toInt();
    if (age < 0 || age > const Duration(minutes: 15).inMilliseconds) {
      await storage.delete(key: pkceKey);
      throw const ApiFailure(400, 'Время входа истекло. Начните вход снова.');
    }
    final result = await api.auth(
      '/auth/native/exchange',
      body: {'code': code, 'codeVerifier': state['verifier']},
    );
    final session = sessionFromAuth(result);
    await storage.delete(key: pkceKey);
    return session;
  }
}

Session sessionFromAuth(Map<String, dynamic> result) {
  if (result['sessionToken'] is! String || result['user'] is! Map) {
    throw const ApiFailure(502, 'Сервер не подтвердил вход.');
  }
  return Session.fromJson({
    'sessionToken': result['sessionToken'],
    'user': result['user'],
    'mfaEnabled': result['mfaEnabled'],
    'mfaRequired': result['mfaRequired'],
  });
}

class AccountLoginPage extends StatefulWidget {
  const AccountLoginPage({super.key, required this.api});
  final SongsApi api;
  @override
  State<AccountLoginPage> createState() => _AccountLoginPageState();
}

class _AccountLoginPageState extends State<AccountLoginPage> {
  final email = TextEditingController(),
      code = TextEditingController(),
      nickname = TextEditingController();
  String? challengeId, error;
  bool busy = false,
      emailEnabled = false,
      yandexEnabled = false,
      loaded = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final result = await widget.api.auth('/auth/session');
      final capabilities = result['capabilities'] as Map? ?? {};
      if (mounted) {
        setState(() {
          emailEnabled = capabilities['email'] == true;
          yandexEnabled = capabilities['yandex'] == true;
          loaded = true;
        });
      }
    } on ApiFailure catch (e) {
      if (mounted) {
        setState(() {
          error = e.message;
          loaded = true;
        });
      }
    }
  }

  Future<void> submit() async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (challengeId == null) {
        final result = await widget.api.auth(
          '/auth/email/start',
          body: {
            'email': email.text.trim(),
            'nickname': nickname.text.trim(),
            'client': 'native',
          },
        );
        if (result['challengeId'] is! String) {
          throw const ApiFailure(502, 'Не удалось запросить код.');
        }
        if (mounted) {
          setState(() => challengeId = result['challengeId'] as String);
        }
      } else {
        final result = await widget.api.auth(
          '/auth/email/verify',
          body: {
            'challengeId': challengeId,
            'code': code.text.trim(),
            'nickname': nickname.text.trim(),
            'client': 'native',
          },
        );
        final session = sessionFromAuth(result);
        if (mounted) Navigator.pop(context, session);
      }
    } on ApiFailure catch (e) {
      if (mounted) setState(() => error = e.message);
    } catch (_) {
      if (mounted) {
        setState(() => error = 'Не удалось завершить вход. Попробуйте снова.');
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Вход в Сад звука')),
    body: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: ListView(
          padding: const EdgeInsets.all(20),
          shrinkWrap: true,
          children: [
            const Text(
              'Аккаунт открывает все пространства, к которым преподаватель дал вам доступ.',
            ),
            const SizedBox(height: 20),
            if (!loaded) const LinearProgressIndicator(),
            if (loaded && !emailEnabled && !yandexEnabled)
              const Text(
                'Вход через аккаунт пока настраивается. Прежние личные ссылки продолжают работать.',
              ),
            if (emailEnabled) ...[
              TextField(
                controller: nickname,
                enabled: !busy && challengeId == null,
                maxLength: 80,
                decoration: const InputDecoration(
                  labelText: 'Как к вам обращаться',
                ),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: email,
                enabled: !busy && challengeId == null,
                keyboardType: TextInputType.emailAddress,
                autocorrect: false,
                decoration: const InputDecoration(
                  labelText: 'Электронная почта',
                ),
              ),
              if (challengeId != null) ...[
                const SizedBox(height: 16),
                const Text(
                  'Код отправлен на вашу почту. Не передавайте его другим.',
                ),
                TextField(
                  controller: code,
                  enabled: !busy,
                  keyboardType: TextInputType.number,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  decoration: const InputDecoration(labelText: 'Код из письма'),
                ),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: busy ? null : submit,
                child: Text(challengeId == null ? 'Получить код' : 'Войти'),
              ),
              if (challengeId != null)
                TextButton(
                  onPressed: busy
                      ? null
                      : () => setState(() {
                          challengeId = null;
                          code.clear();
                        }),
                  child: const Text('Другая почта / новый код'),
                ),
            ],
            if (yandexEnabled)
              OutlinedButton(
                onPressed: busy
                    ? null
                    : () async {
                        try {
                          await NativeAccountAuth(widget.api).startYandex();
                        } on ApiFailure catch (e) {
                          if (mounted) setState(() => error = e.message);
                        } catch (_) {
                          if (mounted) {
                            setState(
                              () => error =
                                  'Не удалось открыть браузер для входа.',
                            );
                          }
                        }
                      },
                child: const Text('Войти с Яндекс ID'),
              ),
            if (busy) const LinearProgressIndicator(),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
          ],
        ),
      ),
    ),
  );
  @override
  void dispose() {
    email.dispose();
    code.dispose();
    nickname.dispose();
    super.dispose();
  }
}

class AccountProfilePage extends StatefulWidget {
  const AccountProfilePage({
    super.key,
    required this.api,
    required this.session,
    required this.spaces,
    this.legacyTeacher,
    required this.onSession,
    required this.onLogout,
    this.onLegacy,
  });
  final SongsApi api;
  final Session session;
  final List<Student> spaces;
  final Session? legacyTeacher;
  final Future<void> Function(Session) onSession;
  final Future<void> Function() onLogout;
  final Future<void> Function()? onLegacy;
  @override
  State<AccountProfilePage> createState() => _AccountProfilePageState();
}

class _AccountProfilePageState extends State<AccountProfilePage> {
  List<Map<String, dynamic>> devices = [], accounts = [];
  String? error;
  bool busy = false;
  final invitation = TextEditingController();
  Future<void> run(Future<void> Function() operation) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await operation();
    } on ApiFailure catch (e) {
      if (mounted) setState(() => error = e.message);
    } catch (_) {
      if (mounted) {
        setState(
          () => error = 'Не удалось выполнить действие. Попробуйте снова.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load() async {
    final data = await widget.api.auth(
      '/auth/sessions',
      session: widget.session,
    );
    List<Map<String, dynamic>> people = [];
    if (widget.session.isTeacher) {
      final result = await widget.api.accountAction(
        widget.session,
        'listAccounts',
      );
      people = (result['accounts'] as List)
          .map((v) => Map<String, dynamic>.from(v as Map))
          .toList();
    }
    if (mounted) {
      setState(() {
        devices = (data['sessions'] as List)
            .map((v) => Map<String, dynamic>.from(v as Map))
            .toList();
        accounts = people;
      });
    }
  }

  @override
  void initState() {
    super.initState();
    run(load);
  }

  Future<void> bind(Map<String, dynamic> account) async {
    final selected = Set<String>.from(account['folderIds'] as List? ?? []);
    final yes = await showDialog<bool>(
      context: context,
      builder: (dialog) => StatefulBuilder(
        builder: (dialog, setDialog) => AlertDialog(
          title: Text('Пространства: ${account['nickname'] ?? 'ученик'}'),
          content: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text(
                    'Изменение доступа не удаляет материалы. При снятии всех отметок аккаунт останется без пространств.',
                  ),
                  for (final space in widget.spaces.where((s) => !s.isArchived))
                    CheckboxListTile(
                      value: selected.contains(space.id),
                      title: Text(space.name),
                      onChanged: (value) => setDialog(() {
                        if (value == true) {
                          selected.add(space.id);
                        } else {
                          selected.remove(space.id);
                        }
                      }),
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: const Text('Отмена'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: const Text('Сохранить доступ'),
            ),
          ],
        ),
      ),
    );
    if (yes != true) return;
    await run(() async {
      await widget.api.accountAction(widget.session, 'bindAccountSpaces', {
        'accountId': account['id'],
        'folderIds': selected.toList(),
      });
      await load();
    });
  }

  String date(Object? value) => value is num
      ? '${DateTime.fromMillisecondsSinceEpoch(value.toInt()).toLocal()}'
            .split('.')
            .first
      : '';
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Мой аккаунт')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Text(
          widget.session.user?['nickname'] as String? ?? 'Аккаунт',
          style: Theme.of(context).textTheme.headlineSmall,
        ),
        if (widget.session.user?['email'] != null)
          Text(widget.session.user!['email'] as String),
        Text(widget.session.isTeacher ? 'Преподаватель' : 'Ученик'),
        if (error != null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
        if (busy) const LinearProgressIndicator(),
        if (!widget.session.isTeacher && widget.legacyTeacher != null)
          OutlinedButton(
            onPressed: busy
                ? null
                : () => run(() async {
                    final yes = await showDialog<bool>(
                      context: context,
                      builder: (dialog) => AlertDialog(
                        title: const Text('Привязать кабинет преподавателя?'),
                        content: const Text(
                          'Этот подтверждённый аккаунт станет владельцем существующего кабинета. Материалы и старые ссылки сохранятся.',
                        ),
                        actions: [
                          TextButton(
                            onPressed: () => Navigator.pop(dialog, false),
                            child: const Text('Отмена'),
                          ),
                          FilledButton(
                            onPressed: () => Navigator.pop(dialog, true),
                            child: const Text('Привязать'),
                          ),
                        ],
                      ),
                    );
                    if (yes != true) return;
                    final result = await widget.api.accountAction(
                      widget.session,
                      'claimOwner',
                      {'key': widget.legacyTeacher!.key},
                    );
                    await widget.onSession(sessionFromAuth(result));
                    if (context.mounted) Navigator.pop(context);
                  }),
            child: const Text('Привязать мой кабинет преподавателя'),
          ),
        if (widget.onLegacy != null)
          TextButton(
            onPressed: busy
                ? null
                : () async {
                    await widget.onLegacy!();
                    if (context.mounted) Navigator.pop(context);
                  },
            child: const Text('Открыть прежний кабинет'),
          ),
        const Divider(height: 32),
        Text(
          'Устройства и входы',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        for (final device in devices)
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(
              '${device['client'] == 'native' ? 'Приложение' : 'Браузер'}${device['current'] == true ? ' · этот вход' : ''}',
            ),
            subtitle: Text('Вход: ${date(device['created'])}'),
            trailing: TextButton(
              onPressed: busy
                  ? null
                  : () => run(() async {
                      await widget.api.auth(
                        '/auth/sessions/revoke',
                        session: widget.session,
                        body: {'sessionId': device['id']},
                      );
                      if (device['current'] == true) {
                        await widget.onLogout();
                      } else {
                        await load();
                      }
                    }),
              child: const Text('Завершить'),
            ),
          ),
        OutlinedButton(
          onPressed: busy ? null : () => run(load),
          child: const Text('Обновить входы'),
        ),
        if (widget.session.isTeacher) ...[
          const Divider(height: 32),
          Text(
            'Доступ учеников',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const Text(
            'Выберите подтверждённый аккаунт и его пространства. Совпадение имени или почты само по себе доступ не выдаёт.',
          ),
          for (final account in accounts)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(account['nickname'] as String? ?? 'Ученик'),
              subtitle: Text(account['email'] as String? ?? 'Яндекс ID'),
              trailing: const Icon(Icons.chevron_right),
              onTap: busy ? null : () => bind(account),
            ),
        ] else ...[
          const Divider(height: 32),
          TextField(
            controller: invitation,
            enabled: !busy,
            decoration: const InputDecoration(
              labelText: 'Код приглашения от преподавателя',
            ),
          ),
          TextButton(
            onPressed: busy
                ? null
                : () => run(() async {
                    await widget.api.accountAction(
                      widget.session,
                      'acceptInvitation',
                      {'invitationCode': invitation.text.trim()},
                    );
                    invitation.clear();
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('Доступ добавлен. Обновите материалы.'),
                        ),
                      );
                    }
                  }),
            child: const Text('Принять приглашение'),
          ),
        ],
        const Divider(height: 32),
        TextButton(
          onPressed: busy ? null : () => run(widget.onLogout),
          child: const Text('Выйти из аккаунта'),
        ),
      ],
    ),
  );
  @override
  void dispose() {
    invitation.dispose();
    super.dispose();
  }
}

class AccountMfaPage extends StatefulWidget {
  const AccountMfaPage({
    super.key,
    required this.api,
    required this.session,
    this.manage = false,
  });
  final SongsApi api;
  final Session session;
  final bool manage;
  @override
  State<AccountMfaPage> createState() => _AccountMfaPageState();
}

class _AccountMfaPageState extends State<AccountMfaPage> {
  final code = TextEditingController();
  String? secret, error;
  List<String>? recovery;
  Session? confirmed;
  bool busy = false, stored = false;
  @override
  void initState() {
    super.initState();
    SpaceLinks.instance.secureScreen(true).catchError((Object _) {});
  }

  Future<void> action(String name) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.api.auth(
        '/auth/mfa/$name',
        session: widget.session,
        body: name == 'setup' ? {} : {'code': code.text.trim()},
      );
      if (!mounted) return;
      if (name == 'setup') {
        if (result['secret'] is! String) {
          throw const ApiFailure(502, 'Не удалось начать настройку защиты.');
        }
        setState(() => secret = result['secret'] as String);
      } else {
        final session = sessionFromAuth(result);
        if (name == 'confirm') {
          final codes = List<String>.from(
            result['recoveryCodes'] as List? ?? [],
          );
          if (codes.length != 10) {
            throw const ApiFailure(
              502,
              'Не удалось получить коды восстановления.',
            );
          }
          setState(() {
            confirmed = session;
            recovery = codes;
            secret = null;
            code.clear();
          });
        } else {
          Navigator.pop(context, session);
        }
      }
    } on ApiFailure catch (e) {
      if (mounted) {
        setState(
          () => error = e.code == 'MFA_INVALID' || e.status == 400
              ? 'Код не подошёл или уже использован. Проверьте время телефона и введите новый код.'
              : e.message,
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => error = 'Не удалось подтвердить защиту. Попробуйте снова.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text(
        'Двухэтапная защита',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
    ),
    body: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(20),
          children: [
            if (recovery != null) ...[
              Text(
                'Сохраните коды восстановления',
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              const Text(
                'Каждый код работает один раз. Сохраните их в надёжном месте отдельно от телефона. Эти коды будут показаны только сейчас.',
              ),
              const SizedBox(height: 16),
              SelectableText(
                recovery!.join('\n'),
                style: const TextStyle(fontFamily: 'Manrope'),
              ),
              TextButton.icon(
                onPressed: () async {
                  await Clipboard.setData(
                    ClipboardData(text: recovery!.join('\n')),
                  );
                },
                icon: const Icon(Icons.copy),
                label: const Text('Скопировать коды'),
              ),
              CheckboxListTile(
                value: stored,
                onChanged: (value) => setState(() => stored = value == true),
                title: const Text('Я сохранил(а) коды восстановления'),
                contentPadding: EdgeInsets.zero,
              ),
              FilledButton(
                onPressed: stored
                    ? () => Navigator.pop(context, confirmed)
                    : null,
                child: const Text('Продолжить'),
              ),
            ] else ...[
              Text(
                widget.session.mfaEnabled
                    ? 'Подтвердите вход'
                    : 'Защитите кабинет преподавателя',
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              const SizedBox(height: 12),
              if (!widget.session.mfaEnabled) ...[
                const Text(
                  'Добавьте Сад звука в приложение-аутентификатор с помощью ключа настройки. Используются шестизначные коды с периодом 30 секунд.',
                ),
                if (secret == null)
                  FilledButton(
                    onPressed: busy ? null : () => action('setup'),
                    child: const Text('Получить ключ настройки'),
                  ),
                if (secret != null) ...[
                  const SizedBox(height: 16),
                  SelectableText(
                    secret!,
                    style: const TextStyle(fontFamily: 'Manrope'),
                  ),
                  TextButton.icon(
                    onPressed: () async {
                      await Clipboard.setData(ClipboardData(text: secret!));
                    },
                    icon: const Icon(Icons.copy),
                    label: const Text('Скопировать ключ'),
                  ),
                ],
              ] else
                const Text(
                  'Введите текущий код из приложения-аутентификатора или один неиспользованный код восстановления.',
                ),
              if (widget.session.mfaEnabled || secret != null) ...[
                const SizedBox(height: 16),
                TextField(
                  controller: code,
                  enabled: !busy,
                  autocorrect: false,
                  enableSuggestions: false,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Код подтверждения',
                  ),
                  onSubmitted: (_) =>
                      action(widget.session.mfaEnabled ? 'verify' : 'confirm'),
                ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: busy
                      ? null
                      : () => action(
                          widget.session.mfaEnabled ? 'verify' : 'confirm',
                        ),
                  child: const Text('Подтвердить'),
                ),
                if (widget.manage && widget.session.mfaEnabled)
                  TextButton(
                    onPressed: busy ? null : () => action('disable'),
                    child: const Text('Отключить и перенастроить защиту'),
                  ),
              ],
            ],
            if (busy) const LinearProgressIndicator(),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
          ],
        ),
      ),
    ),
  );
  @override
  void dispose() {
    code.dispose();
    SpaceLinks.instance.secureScreen(false).catchError((Object _) {});
    super.dispose();
  }
}
