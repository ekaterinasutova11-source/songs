import 'dart:async';
import 'dart:convert';

import 'space_links.dart';
import 'account.dart';
import 'track_analysis.dart';

import 'package:flutter/material.dart';
import 'package:flutter_quill/flutter_quill.dart'
    show FlutterQuillLocalizations;
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:just_audio_background/just_audio_background.dart';

import 'data.dart';
import 'russian_counts.dart';
import 'garden_select.dart';
import 'player.dart';
import 'brand.dart';
import 'lyrics.dart';
import 'ui_settings.dart';
import 'add_student.dart';
import 'metronome.dart';
import 'song_editor.dart';
import 'timed_lyrics.dart';
import 'song_reading.dart';
import 'pdf_reader.dart';
import 'pdf_cache.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await PdfPreviewStore.instance.initialize();
  } catch (_) {
    /* Temporary cleanup must not block login. */
  }
  await JustAudioBackground.init(
    androidNotificationChannelId: 'ru.sadzvuka.songs.audio',
    androidNotificationChannelName: 'Музыка для занятий',
    androidNotificationOngoing: true,
    androidNotificationIcon: 'drawable/ic_stat_songs',
    fastForwardInterval: const Duration(seconds: 5),
    rewindInterval: const Duration(seconds: 5),
  );
  runApp(const SongsApp());
}

abstract interface class SessionStore {
  Future<Session?> read();
  Future<void> save(Session session);
  Future<void> clear();
}

abstract interface class PersonalSessionStore {
  Future<List<Session>> readPersonalAccounts();
  Future<void> rememberPersonal(Session session);
  Future<Session?> readGroupTarget();
  Future<void> saveGroupTarget(Session? target);
}

class SecureSessionStore implements SessionStore, PersonalSessionStore {
  Future<Session?> readAccount() async {
    final value = await _storage.read(key: 'songs.account-session.v1');
    if (value == null) return null;
    try {
      final session = Session.fromJson(
        Map<String, dynamic>.from(jsonDecode(value) as Map),
      );
      return session.isAccount ? session : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> saveAccount(Session session) => _storage.write(
    key: 'songs.account-session.v1',
    value: jsonEncode(session.toJson()),
  );
  Future<void> forgetAccount() =>
      _storage.delete(key: 'songs.account-session.v1');
  Future<Session?> readLegacy() async {
    final value = await _storage.read(key: 'songs.legacy-session.v1');
    if (value == null) return null;
    try {
      return Session.fromJson(
        Map<String, dynamic>.from(jsonDecode(value) as Map),
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> saveLegacy(Session session) => _storage.write(
    key: 'songs.legacy-session.v1',
    value: jsonEncode(session.toJson()),
  );
  static const _storage = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );
  static const _name = 'songs.session.v1';
  @override
  Future<List<Session>> readPersonalAccounts() async {
    final value = await _storage.read(key: 'songs.personal-accounts.v1');
    if (value == null) return [];
    try {
      return (jsonDecode(value) as List)
          .map(
            (item) => Session.fromJson(Map<String, dynamic>.from(item as Map)),
          )
          .where((session) => !session.isTeacher)
          .toList();
    } catch (_) {
      return [];
    }
  }

  @override
  Future<void> rememberPersonal(Session session) async {
    if (session.isTeacher) return;
    final accounts = await readPersonalAccounts();
    await _storage.write(
      key: 'songs.personal-accounts.v1',
      value: jsonEncode([
        session.toJson(),
        ...accounts
            .where((item) => item.key != session.key)
            .map((item) => item.toJson()),
      ]),
    );
  }

  @override
  Future<Session?> readGroupTarget() async {
    final value = await _storage.read(key: 'songs.group-target.v1');
    if (value == null) return null;
    try {
      return Session.fromJson(
        Map<String, dynamic>.from(jsonDecode(value) as Map),
      );
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> saveGroupTarget(Session? target) => target == null
      ? _storage.delete(key: 'songs.group-target.v1')
      : _storage.write(
          key: 'songs.group-target.v1',
          value: jsonEncode(target.toJson()),
        );
  @override
  Future<Session?> read() async {
    final value = await _storage.read(key: _name);
    if (value == null) return null;
    try {
      final json = jsonDecode(value);
      if (json is! Map<String, dynamic>) throw const FormatException();
      return Session.fromJson(json);
    } on FormatException {
      await clear();
      return null;
    }
  }

  @override
  Future<void> save(Session session) =>
      _storage.write(key: _name, value: jsonEncode(session.toJson()));
  @override
  Future<void> clear() async {
    await _storage.delete(key: _name);
    await _storage.delete(key: 'songs.personal-accounts.v1');
    await _storage.delete(key: 'songs.group-target.v1');
    await _storage.delete(key: 'songs.legacy-session.v1');
    await _storage.delete(key: NativeAccountAuth.pkceKey);
    await forgetAccount();
  }
}

class SongsApp extends StatefulWidget {
  const SongsApp({
    super.key,
    this.api,
    this.store,
    this.uiStore,
    this.player,
    this.metronome,
  });
  final SongsApi? api;
  final SessionStore? store;
  final UiSettingsStore? uiStore;
  final PlayerController? player;
  final MetronomeController? metronome;
  @override
  State<SongsApp> createState() => _SongsAppState();
}

class _SongsAppState extends State<SongsApp> {
  late final _settings = UiSettingsController(
    widget.uiStore ?? SecureUiSettingsStore(),
  );
  @override
  void initState() {
    super.initState();
    unawaited(_settings.load());
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _settings,
      builder: (context, _) => MaterialApp(
        title: 'Сад звука',
        localizationsDelegates: const [
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
          FlutterQuillLocalizations.delegate,
        ],
        supportedLocales: const [Locale('ru'), Locale('en')],
        debugShowCheckedModeBanner: false,
        theme: gardenTheme(
          Brightness.light,
          controlExtent: 48 / _settings.scale.clamp(.85, 1.0),
        ),
        darkTheme: gardenTheme(
          Brightness.dark,
          controlExtent: 48 / _settings.scale.clamp(.85, 1.0),
        ),
        themeMode: _settings.themeMode,
        builder: (context, child) => UiSettingsScope(
          controller: _settings,
          child: ListenableBuilder(
            listenable: _settings,
            builder: (context, _) =>
                ScaledInterface(scale: _settings.scale, child: child!),
          ),
        ),
        home: LibraryHome(
          api: widget.api,
          store: widget.store,
          player: widget.player,
          metronome: widget.metronome,
        ),
      ),
    );
  }

  @override
  void dispose() {
    _settings.dispose();
    super.dispose();
  }
}

class LibraryHome extends StatefulWidget {
  const LibraryHome({
    super.key,
    this.api,
    this.store,
    this.player,
    this.metronome,
  });
  final SongsApi? api;
  final SessionStore? store;
  final PlayerController? player;
  final MetronomeController? metronome;
  @override
  State<LibraryHome> createState() => _LibraryHomeState();
}

class _LibraryHomeState extends State<LibraryHome> with WidgetsBindingObserver {
  late final SongsApi _api = widget.api ?? SongsApi();
  late final SessionStore _store = widget.store ?? SecureSessionStore();
  late final PlayerController _player =
      widget.player ??
      PlayerController(onAccessDenied: () => _mediaDenied(fromPlayback: true));
  final _link = TextEditingController();
  MetronomeController? _metronome;
  bool _fileBusy = false;
  bool _orderBusy = false;
  int _songOrderRevision = 0;
  final Map<String, List<String>> _songOrders = {};
  String _readingFont = 'Современный';
  Session? _session;
  Session? _legacySession;
  Session? _savedAccount;
  ({String folder, String? song})? _accountTarget;
  Session? _pendingGroup;
  final List<Session> _personalAccounts = [];
  Future<void> _rememberPersonalSession(
    Session session,
    Library library,
  ) async {
    if (session.isAccount) return;
    final own = library.students
        .where(
          (space) =>
              space.id == library.personalSpaceId && space.kind == 'individual',
        )
        .firstOrNull;
    if (session.isTeacher || own == null) return;
    _personalAccounts.removeWhere((item) => item.key == session.key);
    _personalAccounts.insert(
      0,
      Session(key: session.key, mode: 's', label: own.name),
    );
    if (_remember && _store is PersonalSessionStore) {
      final epoch = _epoch;
      try {
        await _changeStore(() async {
          if (!mounted || epoch != _epoch) return;
          await (_store as PersonalSessionStore).rememberPersonal(
            Session(key: session.key, mode: 's', label: own.name),
          );
        });
      } catch (_) {
        /* A temporary secure-storage error must not block live access. */
      }
    }
  }

  Library? _library;
  String? _studentId, _songId, _error, _lyrics;
  String _query = '';
  bool _songSearchExpanded = false;
  bool _homeSearchExpanded = false;
  String _songSort = 'manual';
  bool _loading = true, _refreshing = false, _remember = true;
  bool _archive = false, _blocked = false, _lyricsLoading = false;
  int _epoch = 0, _textEpoch = 0;
  Future<void> _storeOperations = Future<void>.value();
  Timer? _timer;
  Student? get _student =>
      _library?.students.where((s) => s.id == _studentId).firstOrNull;
  Song? get _song => _student?.songs.where((s) => s.key == _songId).firstOrNull;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _player.addListener(_playerChanged);
    unawaited(_restore().whenComplete(_connectLinks));

    _timer = Timer.periodic(const Duration(seconds: 60), (_) {
      if (_session != null && !_refreshing && !_loading) {
        unawaited(_refresh(quiet: true));
      }
    });
  }

  String _lastPlayerState = '';
  void _playerChanged() {
    final state =
        '${_player.playingFolderId}/${_player.playingFileName}/${_player.isPlaying}/${_player.presentation}';
    if (mounted && state != _lastPlayerState) {
      setState(() => _lastPlayerState = state);
    }
  }

  Future<void> _restore() async {
    final epoch = _epoch;
    try {
      final session = await _store.read();
      if (_store is SecureSessionStore) {
        _legacySession = await (_store).readLegacy();
        _savedAccount = await (_store).readAccount();
      }
      if (_store is PersonalSessionStore) {
        _personalAccounts.addAll(
          await (_store as PersonalSessionStore).readPersonalAccounts(),
        );
        _pendingGroup = await (_store as PersonalSessionStore)
            .readGroupTarget();
      }
      if (!mounted || epoch != _epoch) return;
      if (session != null) {
        _setSession(session);
        await _refresh();
      }
    } catch (_) {
      if (mounted && epoch == _epoch) {
        _error = 'Не удалось открыть сохранённый вход. Вставьте личную ссылку заново.';
      }
    } finally {
      if (mounted && (epoch == _epoch || _blocked)) {
        setState(() => _loading = false);
      }
    }
  }

  void _setSession(Session session) {
    if (_session?.key != session.key) {
      _orderBusy = false;
      _songOrders.clear();
    }
    if (_metronome != null && _metronome!.isTeacher != session.isTeacher) {
      _metronome!.dispose();
      _metronome = null;
    }
    _metronome ??=
        (widget.metronome ?? MetronomeController(isTeacher: session.isTeacher));
    _session = session;
    _studentId = session.folder;
    _songId = session.song;
    _archive = session.archive;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _session != null &&
        !_refreshing) {
      unawaited(_refresh(quiet: true));
    }
  }

  Future<void> _choosePersonal() async {
    var enteredLink = '';
    final value = await showDialog<String>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('Личные входы'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ..._personalAccounts.map(
                (account) => ListTile(
                  title: Text(account.label ?? 'Личный вход'),
                  onTap: () => Navigator.pop(
                    dialog,
                    'https://sadzvuka.ru/#/s/${account.key}',
                  ),
                ),
              ),
              TextField(
                onChanged: (value) => enteredLink = value,
                decoration: const InputDecoration(
                  labelText: 'Другая личная ссылка',
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog),
            child: const Text('Отмена'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialog, enteredLink),
            child: const Text('Открыть'),
          ),
        ],
      ),
    );
    if (!mounted || value == null || value.trim().isEmpty) return;
    _link.text = value;
    await _login();
  }

  Future<void> _login() async {
    if (_loading) return;
    Session session;
    try {
      session = Session.parse(_link.text);
    } on FormatException {
      setState(
        () => _error =
            'Вставьте личную ссылку на «Сад звука», которую дал преподаватель.',
      );
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    unawaited(_player.stop());
    unawaited(PdfPreviewStore.instance.clear().catchError((Object _) {}));
    TrackAnalysis.clearCache();
    clearTimingDrafts();
    _textEpoch++;
    _library = null;
    _lyrics = null;
    _lyricsLoading = false;
    _blocked = false;
    _refreshing = false;
    final epoch = ++_epoch;
    setState(() {
      _setSession(session);
      _loading = true;
      _error = null;
    });
    _link.clear();
    await _refresh();
    if (!mounted || epoch != _epoch) {
      if (mounted && _blocked) setState(() => _loading = false);
      return;
    }
    if (_library != null) {
      try {
        await _changeStore(() async {
          if (!mounted || epoch != _epoch) return;
          if (_remember) {
            await _store.save(_session!);
          } else {
            await _store.clear();
          }
        });
      } catch (_) {
        if (mounted) {
          _message('Вход открыт, но сохранить его на устройстве не удалось.');
        }
      }
    }
    if (mounted && epoch == _epoch) setState(() => _loading = false);
  }

  Future<void> _accountLogin() async {
    final epoch = _epoch;
    if (_savedAccount != null) {
      final saved = _savedAccount!;
      try {
        final result = await _api.auth('/auth/session', session: saved);
        if (!mounted || epoch != _epoch) return;
        if (result['authenticated'] != true || result['user'] is! Map) {
          throw const ApiFailure(401, 'Войдите снова.');
        }
        await _acceptAccount(
          Session.account(
            saved.sessionToken!,
            Map<String, dynamic>.from(result['user'] as Map),
            mfaEnabled: result['mfaEnabled'] == true,
            mfaRequired: result['mfaRequired'] == true,
          ),
        );
        return;
      } on ApiFailure catch (e) {
        if (e.status != 401) {
          if (mounted) _message(e.message);
          return;
        }
        _savedAccount = null;
        if (_store is SecureSessionStore) await (_store).forgetAccount();
      }
    }
    if (!mounted || epoch != _epoch) return;
    final session = await Navigator.of(context).push<Session>(
      MaterialPageRoute(builder: (_) => AccountLoginPage(api: _api)),
    );
    if (session != null && mounted && epoch == _epoch) {
      await _acceptAccount(session);
    }
  }

  Future<void> _acceptAccount(Session session) async {
    final before = _epoch;
    final previous = _session;
    if (previous != null && !previous.isAccount) {
      _legacySession = previous;
      if (_store is SecureSessionStore) {
        await _changeStore(() async {
          if (mounted && before == _epoch) {
            await (_store).saveLegacy(previous);
          }
        });
      }
    }
    if (!mounted || before != _epoch) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
    await _player.stop();
    await _metronome?.stop();
    if (!mounted || before != _epoch) return;
    _savedAccount = session;
    unawaited(PdfPreviewStore.instance.clear().catchError((Object _) {}));
    TrackAnalysis.clearCache();
    clearTimingDrafts();
    _epoch++;
    final epoch = _epoch;
    _textEpoch++;
    setState(() {
      _setSession(session);
      _studentId = _accountTarget?.folder;
      _songId = _accountTarget?.song;
      _accountTarget = null;
      _library = null;
      _lyrics = null;
      _lyricsLoading = false;
      _refreshing = false;
      _blocked = false;
      _loading = true;
      _error = null;
    });
    try {
      await _changeStore(() async {
        if (!mounted || epoch != _epoch) return;
        if (_store is SecureSessionStore) await (_store).saveAccount(session);
        await _store.save(session);
      });
    } catch (_) {
      if (mounted) _message('Не удалось сохранить вход на устройстве.');
    }
    if (!mounted || epoch != _epoch) return;
    if (session.mfaRequired) {
      if (mounted) setState(() => _loading = false);
      await _completeMfa();
      return;
    }
    await _refresh();
    if (mounted && epoch == _epoch) setState(() => _loading = false);
  }

  Future<void> _profile() async {
    final session = _session;
    if (session?.isAccount != true) {
      await _accountLogin();
      return;
    }
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => AccountProfilePage(
          api: _api,
          session: session!,
          spaces: _library?.students ?? [],
          legacyTeacher: _legacySession?.isTeacher == true
              ? _legacySession
              : null,
          onSession: _acceptAccount,
          onLogout: _logout,
          onLegacy: _legacySession == null
              ? null
              : () async {
                  final legacy = _legacySession!;
                  await _player.stop();
                  _epoch++;
                  _textEpoch++;
                  setState(() {
                    _setSession(legacy);
                    _library = null;
                    _lyrics = null;
                    _refreshing = false;
                    _blocked = false;
                  });
                  await _changeStore(() => _store.save(legacy));
                  await _refresh();
                },
        ),
      ),
    );
    if (mounted) await _refresh(quiet: true);
  }

  Future<void> _completeMfa() async {
    final session = _session;
    final epoch = _epoch;
    if (session?.isAccount != true) return;
    Session checked = session!;
    try {
      final result = await _api.auth('/auth/session', session: session);
      if (!mounted || epoch != _epoch) return;
      if (result['authenticated'] != true || result['user'] is! Map) {
        throw const ApiFailure(401, 'Войдите снова.');
      }
      checked = Session.account(
        session.sessionToken!,
        Map<String, dynamic>.from(result['user'] as Map),
        mfaEnabled: result['mfaEnabled'] == true,
        mfaRequired: result['mfaRequired'] == true,
      );
    } on ApiFailure catch (e) {
      if (mounted && epoch == _epoch) _message(e.message);
      return;
    }
    if (!mounted || epoch != _epoch) return;
    if (!checked.mfaRequired) {
      await _acceptAccount(checked);
      return;
    }
    final next = await Navigator.of(context).push<Session>(
      MaterialPageRoute(
        builder: (_) => AccountMfaPage(api: _api, session: checked),
      ),
    );
    if (mounted && epoch == _epoch && next != null) await _acceptAccount(next);
  }

  Future<void> _changeStore(Future<void> Function() action) {
    final next = _storeOperations.then((_) => action());
    _storeOperations = next.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    return next;
  }

  Future<void> _refresh({bool quiet = false}) async {
    final session = _session;
    if (session == null || _refreshing) return;
    if (session.isAccount && session.mfaRequired) return;
    final epoch = _epoch;
    final orderRevision = _songOrderRevision;
    _refreshing = true;
    if (!quiet && mounted) setState(() => _error = null);
    try {
      final library = await _api.library(session);
      if (!mounted || epoch != _epoch) return;
      await _rememberPersonalSession(session, library);
      if (!mounted || epoch != _epoch) return;
      if (_pendingGroup != null && !session.isTeacher) {
        final target = _pendingGroup!;
        if (library.students.any((space) => space.id == target.folder)) {
          _studentId = target.folder;
          _songId = target.song;
          _pendingGroup = null;
          if (_store is PersonalSessionStore) {
            await _changeStore(() async {
              if (!mounted || epoch != _epoch) return;
              await (_store as PersonalSessionStore).saveGroupTarget(null);
            });
          }
        }
      }
      if (!mounted || epoch != _epoch) return;
      final previousSpace = _studentId;
      final previousLyricsModified = _song?.lyricsFile?.modified;
      var spaceRemoved = false;
      setState(() {
        _library = library;
        if (!_orderBusy && orderRevision == _songOrderRevision) {
          _songOrders.clear();
        }
        const fontNames = {
          'modern': 'Современный',
          'garden': 'Изящный',
          'book': 'Книжный',
          'clear': 'Простой',
          'spacious': 'Просторный',
          'times': 'Классический',
          'mono': 'Моноширинный',
          'rounded': 'Контрастный',
        };
        final synced = fontNames[library.preferences['readingFont']];
        _readingFont = synced ?? 'Современный';
        if (_studentId != null &&
            !library.students.any((s) => s.id == _studentId)) {
          final aliased = library.students
              .where(
                (s) => s.alias == _studentId || s.aliases.contains(_studentId),
              )
              .firstOrNull;
          if (aliased != null) _studentId = aliased.id;
        }
        _blocked = false;
        _error = _pendingGroup == null ? null : 'У этого личного входа нет доступа к выбранной группе. Можно открыть другую личную ссылку.';
        if (!session.isTeacher && _studentId == null) {
          _studentId = library.personalSpaceId;
        }
        if (_studentId != null &&
            !library.students.any((s) => s.id == _studentId)) {
          spaceRemoved = true;
          if (session.isAccount) {
            _error = 'Для выбранного пространства нужен доступ преподавателя.';
          }
          _studentId = session.isTeacher ? null : library.personalSpaceId;
          _songId = null;
        }
        if (spaceRemoved || previousSpace != _studentId) {
          _textEpoch++;
          _lyrics = null;
          _lyricsLoading = false;
        }
        if (_song?.lyricsFile?.modified != previousLyricsModified) {
          _textEpoch++;
          _lyrics = null;
          _lyricsLoading = false;
        }
        if (_songId != null &&
            !(_student?.songs.any((s) => s.key == _songId) ?? false)) {
          _songId = null;
        }
      });
      final playingSpace = library.students
          .where((s) => s.id == _player.playingFolderId)
          .firstOrNull;
      final playingSong = playingSpace?.songs
          .where((song) => song.key == _player.playingSongKey)
          .firstOrNull;
      if (playingSong != null) _player.updateSongMetadata(playingSong);
      if (_player.hasTrack &&
          (playingSpace == null ||
              !playingSpace.songs.any(
                (song) => song.variants.any(
                  (v) => v.file.name == _player.playingFileName,
                ),
              ))) {
        await _player.stop();
      }
      if (!mounted || epoch != _epoch) return;
      if (_song != null && _lyrics == null && !_lyricsLoading) {
        unawaited(_loadLyrics());
      }
    } on ApiFailure catch (failure) {
      if (mounted && epoch == _epoch) {
        if (failure.code == 'PERSONAL_ACCESS_REQUIRED' &&
            failure.spaceId != null) {
          await _openLegacyGroup(failure.spaceId!, session.song, epoch);
        } else {
          _failure(failure, quiet: quiet);
        }
      }
    } catch (_) {
      if (mounted && epoch == _epoch && (!quiet || _library == null)) {
        setState(
          () => _error =
              'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.',
        );
      }
    } finally {
      if (epoch == _epoch) _refreshing = false;
    }
  }

  Future<void> _openLegacyGroup(String id, String? song, int epoch) async {
    // Synthetic key is only a serializable target, never sent as authorization.
    _pendingGroup = Session(
      key: 'pending-group',
      mode: 's',
      folder: id,
      song: song,
    );
    if (_store is PersonalSessionStore) {
      final target = _pendingGroup;
      await _changeStore(() async {
        if (!mounted || epoch != _epoch) return;
        await (_store as PersonalSessionStore).saveGroupTarget(target);
      });
    }
    for (final candidate in List<Session>.of(_personalAccounts)) {
      if (!mounted || epoch != _epoch) return;
      try {
        final allowed = await _api.library(candidate);
        if (!mounted || epoch != _epoch) return;
        if (allowed.role == 'student' &&
            allowed.students.any((space) => space.id == id)) {
          _refreshing = false;
          _setSession(
            Session(key: candidate.key, mode: 's', folder: id, song: song),
          );
          await _refresh();
          if (!mounted || epoch != _epoch || _blocked || _library == null) {
            return;
          }
          final selected = _session!;
          if (_remember) {
            await _changeStore(() async {
              if (!mounted || epoch != _epoch) return;
              await _store.save(selected);
            });
          }
          return;
        }
      } catch (_) {
        /* Try other explicitly saved personal identities. */
      }
    }
    if (!mounted || epoch != _epoch) return;
    await _player.stop();
    setState(() {
      _session = null;
      _library = null;
      _blocked = false;
      _loading = false;
      _error = 'Откройте свою личную ссылку, чтобы войти в группу. После входа вернёмся в это пространство.';
    });
  }

  void _deny() {
    unawaited(PdfPreviewStore.instance.clear().catchError((Object _) {}));
    if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
    TrackAnalysis.clearCache();
    clearTimingDrafts();
    if (!mounted) return;
    _epoch++;
    _refreshing = false;
    unawaited(_player.stop());
    unawaited(_metronome?.stop());
    _textEpoch++;
    setState(() {
      _library = null;
      _lyrics = null;
      _lyricsLoading = false;
      _blocked = true;
      _loading = false;
      _error = 'Доступ к материалам закрыт. Обратитесь к преподавателю. Материалы сохраняются.';
    });
  }

  // A removed membership must not sign the pupil out of personal materials.
  // Rechecking the library still blocks an archived/invalid personal key.
  void _mediaDenied({bool fromPlayback = false}) {
    if (!mounted) return;
    if (!fromPlayback &&
        (_session?.isTeacher != false ||
            _studentId == _library?.personalSpaceId)) {
      _deny();
      return;
    }
    _epoch++;
    _textEpoch++;
    _refreshing = false;
    unawaited(_player.stop());
    setState(() {
      _studentId = _session?.isTeacher == true
          ? null
          : _library?.personalSpaceId;
      _songId = null;
      _lyrics = null;
      _lyricsLoading = false;
      _error = 'Доступ к общему пространству изменился. Обновляем материалы.';
    });
    unawaited(_refresh(quiet: true));
  }

  void _selectSpace(String id) {
    if (_studentId == id ||
        !(_library?.students.any((space) => space.id == id) ?? false)) {
      return;
    }
    _textEpoch++;
    setState(() {
      _studentId = id;
      _songId = null;
      _lyrics = null;
      _lyricsLoading = false;
      _query = '';
      _error = null;
    });
  }

  void _failure(ApiFailure failure, {bool quiet = false}) {
    if (failure.code == 'MFA_REQUIRED' && _session?.isAccount == true) {
      final session = _session!;
      _deny();
      setState(
        () => _session = Session.account(
          session.sessionToken!,
          session.user!,
          mfaEnabled: session.mfaEnabled,
          mfaRequired: true,
        ),
      );
      return;
    }
    if (failure.status == 401 || failure.status == 403) {
      _deny();
    } else if (!quiet || _library == null) {
      setState(() => _error = failure.message);
    }
  }

  Future<void> _logout() async {
    final account = _session;
    if (account?.isAccount == true) {
      try {
        await _api.auth('/auth/logout', session: account, body: {});
      } on ApiFailure catch (e) {
        if (e.status != 401) {
          if (mounted) _message(e.message);
          return;
        }
      }
    }
    unawaited(PdfPreviewStore.instance.clear().catchError((Object _) {}));
    if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
    TrackAnalysis.clearCache();
    clearTimingDrafts();
    _personalAccounts.clear();
    _pendingGroup = null;
    final epoch = ++_epoch;
    _textEpoch++;
    setState(() {
      _session = null;
      _legacySession = null;
      _savedAccount = null;
      _library = null;
      _studentId = null;
      _songId = null;
      _lyrics = null;
      _lyricsLoading = false;
      _refreshing = false;
      _blocked = false;
      _loading = true;
      _error = null;
      _query = '';
    });
    unawaited(_player.stop());
    unawaited(_metronome?.stop());
    _metronome?.dispose();
    _metronome = null;
    String? error;
    try {
      await _changeStore(_store.clear);
    } catch (_) {
      error = 'Не удалось удалить сохранённый вход. Повторите выход при следующем запуске.';
    }
    if (mounted && epoch == _epoch) {
      setState(() {
        _loading = false;
        _error = error;
      });
    }
  }

  Future<void> _loadLyrics() async {
    final file = _song?.lyricsFile;
    final student = _student;
    final session = _session;
    final token = ++_textEpoch;
    setState(() {
      _lyrics = null;
      _lyricsLoading = file != null;
    });
    if (file == null || student == null || session == null) return;
    try {
      final text = await _api.lyrics(session, student.id, file);
      if (mounted && token == _textEpoch) setState(() => _lyrics = text);
    } on ApiFailure catch (failure) {
      if (mounted && token == _textEpoch) {
        if (failure.status == 403) {
          _mediaDenied();
        } else {
          _failure(failure);
        }
      }
    } catch (_) {
      if (mounted && token == _textEpoch) {
        _message('Не удалось загрузить текст. Проверьте интернет.');
      }
    } finally {
      if (mounted && token == _textEpoch) {
        setState(() => _lyricsLoading = false);
      }
    }
  }

  void _message(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  void _openSong(Song song) {
    setState(() {
      _songId = song.key;
      _error = null;
    });
    unawaited(_loadLyrics());
  }

  void _back() {
    _textEpoch++;
    setState(() {
      if (_songId != null) {
        _songId = null;
        _lyrics = null;
        _lyricsLoading = false;
      } else {
        _studentId = null;
      }
      _query = '';
      _error = null;
    });
  }

  void _home() {
    if (_session == null || _library == null || _blocked) return;
    _textEpoch++;
    setState(() {
      _studentId = _session!.isTeacher ? null : _library!.personalSpaceId;
      _songId = null;
      _lyrics = null;
      _lyricsLoading = false;
      _archive = false;
      _query = '';
      _error = null;
    });
  }

  Future<void> _addStudent() async {
    final session = _session;
    final epoch = _epoch;
    if (session == null || !session.isTeacher || _blocked) return;
    final created = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) =>
          AddStudentDialog(create: (name) => _api.createStudent(session, name)),
    );
    if (!mounted || epoch != _epoch) return;
    if (created == true) {
      _home();
      _message('Ученик добавлен');
    }
    await _refresh(quiet: true);
  }

  void _showMetronome() {
    if (_session == null || _blocked) return;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (context) => ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * .8,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 20),
          child: MetronomePanel(
            controller: _metronome,
            isTeacher: _session?.isTeacher == true,
          ),
        ),
      ),
    );
  }

  Future<void> _editSong() async {
    final song = _song, space = _student, session = _session;
    if (song == null || space == null || session == null || _blocked) return;
    final epoch = _epoch;
    try {
      final original = song.lyricsFile == null
          ? ''
          : await _api.lyrics(session, space.id, song.lyricsFile!);
      if (!mounted || epoch != _epoch) return;
      await Navigator.push<bool>(
        context,
        MaterialPageRoute(
          builder: (_) => SongEditorPage(
            song: song,
            text: original,
            teacher: session.isTeacher,
            canEditNotes:
                session.isTeacher ||
                (space.kind == 'individual' &&
                    _library?.personalSpaceId == space.id),
            save: (result) async {
              if (epoch != _epoch) {
                throw const ApiFailure(
                  403,
                  'Вход изменился. Откройте песню заново.',
                );
              }
              final changedText =
                  result.text != original ||
                  song.lyricsFile == null && result.text.isNotEmpty;
              final patch = <String, dynamic>{
                if (result.author != (song.meta['author'] ?? ''))
                  'author': result.author,
                if (result.notes != (song.meta['notes'] ?? ''))
                  'notes': result.notes,
                if (result.translation != (song.meta['translation'] ?? ''))
                  'translation': result.translation,
              };
              await _api.editSong(session, space.id, song.key, {
                if (changedText)
                  'lyrics': {
                    'name': song.lyricsFile?.name ?? '${song.title}.txt',
                    'text': result.text,
                    'expectedModified': song.lyricsFile?.modified,
                  },
                if (session.isTeacher && result.title != song.title)
                  'name': result.title,
                if (patch.isNotEmpty) 'patch': patch,
                if (patch.isNotEmpty)
                  'expectedPatch': {
                    for (final key in patch.keys) key: song.meta[key] ?? '',
                  },
              });
              if (mounted && epoch == _epoch) {
                setState(() {
                  _songId = songKey(result.title);
                  _lyrics = null;
                });
              }
            },
          ),
        ),
      );
      if (mounted && epoch == _epoch) await _refresh(quiet: true);
    } on ApiFailure catch (e) {
      if (mounted) _message(e.message);
    } catch (_) {
      if (mounted) _message('Не удалось открыть редактор. Проверьте интернет.');
    }
  }

  Future<void> _pitchPanel() async {
    final epoch = _epoch;
    final session = _session,
        folder = _player.playingFolderId,
        name = _player.sourceFileName;
    if (session == null || folder == null || name == null) return;
    var shift = _player.semitones;
    var busy = false;
    String? status;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, update) {
          Future<void> render(String mode) async {
            if (busy) return;
            update(() {
              busy = true;
              status = 'Готовим качественную версию…';
            });
            try {
              final result = await _api.renderAudio(
                session,
                folder,
                name,
                shift,
                mode == 'preview' ? 1 : _player.speed,
                publish: mode == 'publish',
              );
              if (!mounted ||
                  !sheet.mounted ||
                  _session != session ||
                  _player.playingFolderId != folder ||
                  _player.sourceFileName != name) {
                return;
              }
              if (mode == 'preview') {
                _player.semitones = shift;
                await _player.previewRendered(
                  Uri.parse(result['href'] as String),
                );
              }
              if (mode == 'download') {
                final bytes = await _api.downloadRendered(
                  Uri.parse(result['href'] as String),
                );
                if (!mounted || epoch != _epoch || _session != session) return;
                await FilePicker.saveFile(
                  fileName: result['name'] as String,
                  bytes: bytes,
                );
              }
              if (mode == 'publish') await _refresh(quiet: true);
              if (sheet.mounted) {
                update(
                  () => status = mode == 'publish'
                      ? 'Версия добавлена в пространство'
                      : mode == 'download'
                      ? 'Версия сохранена'
                      : 'Прослушивание готово',
                );
              }
            } on ApiFailure catch (e) {
              if (sheet.mounted) {
                update(
                  () => status = e.status == 0 && mode == 'publish'
                      ? 'Ответ задержался. Проверьте список дорожек перед повторной публикацией.'
                      : e.message,
                );
              }
            } catch (_) {
              if (sheet.mounted) {
                update(
                  () => status =
                      'Не удалось обработать запись. Попробуйте позже.',
                );
              }
            } finally {
              if (sheet.mounted) update(() => busy = false);
            }
          }

          return SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Высота ${shift >= 0 ? '+' : ''}$shift полутонов',
                    style: Theme.of(sheet).textTheme.titleLarge,
                  ),
                  Slider(
                    min: -12,
                    max: 12,
                    divisions: 24,
                    value: shift.toDouble(),
                    label: '$shift',
                    onChanged: busy
                        ? null
                        : (v) => update(() => shift = v.round()),
                  ),
                  Text(
                    'Скорость ${_player.speed.toStringAsFixed(2)}× · оригинал сохраняется',
                  ),
                  if (status != null)
                    Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(status!),
                    ),
                  if (busy) const LinearProgressIndicator(),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 8,
                    children: [
                      TextButton.icon(
                        onPressed: busy ? null : () => render('preview'),
                        icon: const Icon(Icons.play_arrow),
                        label: const Text('Послушать'),
                      ),
                      TextButton.icon(
                        onPressed: busy ? null : () => render('download'),
                        icon: const Icon(Icons.download),
                        label: const Text('Скачать'),
                      ),
                      if (session.isTeacher)
                        FilledButton(
                          onPressed: busy ? null : () => render('publish'),
                          child: const Text('Добавить в пространство'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _archiveSpace(Student space) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(
          space.isArchived
              ? 'Восстановить доступ?'
              : 'Закрыть доступ и убрать в архив?',
        ),
        content: const Text(
          'Все материалы сохранятся. Прежняя ссылка работает после восстановления.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Продолжить'),
          ),
        ],
      ),
    );
    if (confirmed != true || _session == null) return;
    try {
      await _api.teacherAction(
        _session!,
        space.isArchived ? 'restoreStudent' : 'archiveStudent',
        {'folder': space.id},
      );
      await _refresh();
    } on ApiFailure catch (e) {
      _message(e.message);
    }
  }

  String? _incomingLink;
  bool _openingLink = false;

  Future<void> _connectLinks() async {
    if (!mounted) return;
    SpaceLinks.instance.onLink = (value) async {
      if (!mounted) return;
      if (NativeAccountAuth.handoffCode(value) != null) {
        final epoch = _epoch;
        try {
          final session = await NativeAccountAuth(_api).exchange(value);
          if (mounted && epoch == _epoch) await _acceptAccount(session);
        } on ApiFailure catch (e) {
          if (mounted) _message(e.message);
        } catch (_) {
          if (mounted) _message('Не удалось завершить вход. Начните снова.');
        }
        return;
      }
      final publicTarget = accountRoute(value);
      if (publicTarget != null) {
        if (_session?.isAccount != true) {
          _accountTarget = publicTarget;
          await _accountLogin();
        } else {
          setState(() {
            _studentId = publicTarget.folder;
            _songId = publicTarget.song;
            _lyrics = null;
            _textEpoch++;
          });
          await _refresh();
        }
        return;
      }
      try {
        Session.parse(value);
      } catch (_) {
        return;
      }
      _incomingLink = value;
      if (_openingLink) return;
      _openingLink = true;
      try {
        while (mounted && _incomingLink != null) {
          while (mounted && _loading) {
            await Future<void>.delayed(const Duration(milliseconds: 100));
          }
          if (!mounted) break;
          _link.text = _incomingLink!;
          _incomingLink = null;
          await _login();
        }
      } finally {
        _openingLink = false;
      }
    };
    try {
      final value = await SpaceLinks.instance.initialLink();
      if (value != null) await SpaceLinks.instance.onLink?.call(value);
    } catch (_) {
      /* No native link bridge in widget tests/iOS yet. */
    }
  }

  Future<void> _shareSpace() async {
    final session = _session, space = _student;
    final epoch = _epoch;
    if (session == null || space == null) return;
    try {
      final result = await _api.spaceLink(session, space.id);
      if (!mounted || epoch != _epoch) return;
      final link = result['href'] as String;
      await SpaceLinks.instance.share(link, space.name);
    } catch (_) {
      if (mounted && epoch == _epoch) {
        _message('Не удалось подготовить ссылку. Проверьте соединение.');
      }
    }
  }

  Future<void> _deletePdf(SongFile file) async {
    final session = _session, space = _student;
    final epoch = _epoch;
    if (session?.isTeacher != true || space == null || _fileBusy) return;
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Удалить PDF?'),
        content: Text(file.name),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Удалить'),
          ),
        ],
      ),
    );
    if (yes != true || !mounted || epoch != _epoch) return;
    setState(() => _fileBusy = true);
    try {
      await _api.teacherAction(session!, 'delete', {
        'folder': space.id,
        'name': file.name,
      });
      if (mounted && epoch == _epoch) await _refresh(quiet: true);
    } catch (_) {
      if (mounted && epoch == _epoch) _message('Не удалось удалить PDF.');
    } finally {
      if (mounted && epoch == _epoch) setState(() => _fileBusy = false);
    }
  }

  Future<void> _uploadPdf(Song song) async {
    final session = _session, space = _student;
    if (session?.isTeacher != true || space == null || _fileBusy) return;
    final epoch = _epoch;
    setState(() => _fileBusy = true);
    try {
      final file = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: ['pdf'],
      );
      if (file == null || !mounted || epoch != _epoch) return;
      final length = await file.length();
      if (length != null) validateUploadSize(length);
      await _api.upload(
        session!,
        space.id,
        pdfUploadName(song.title, file.name),
        await file.readAsBytes(),
        overwrite: false,
        canContinue: () => mounted && epoch == _epoch,
      );
      if (mounted && epoch == _epoch) await _refresh(quiet: true);
    } on ApiFailure catch (e) {
      _message(e.message);
    } catch (_) {
      _message('Не удалось загрузить PDF.');
    } finally {
      if (mounted) setState(() => _fileBusy = false);
    }
  }

  Future<void> _editTimings() async {
    final song = _song, space = _student, session = _session, text = _lyrics;
    if (song == null || space == null || session == null || text == null) {
      return;
    }
    final epoch = _epoch;
    await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => TimingEditorPage(
          song: song,
          text: text,
          style: readingFonts[_readingFont],
          draftId: '${session.key}/${space.id}',
          player: _player,
          playTrack: (v) =>
              _player.playVariant(_api, session, space.id, song, v),
          currentPosition: (track) =>
              _player.playingFolderId == space.id &&
                  _player.playingFileName == track
              ? _player.position
              : null,
          saveForTrack: (timings, expected, track, expectedTrack) async {
            if (epoch != _epoch) throw const ApiFailure(403, 'Вход изменился.');
            await _api.saveTimings(
              session,
              space.id,
              song.key,
              timings,
              expectedTimings: expected,
              track: track,
              expectedTrackTimings: expectedTrack,
            );
          },
          save: (timings) async {
            if (epoch != _epoch) throw const ApiFailure(403, 'Вход изменился.');
            await _api.saveTimings(
              session,
              space.id,
              song.key,
              timings,
              expectedTimings: song.meta['timings'],
            );
          },
        ),
      ),
    );
    if (mounted && epoch == _epoch) await _refresh(quiet: true);
  }

  Future<void> _playTimedLine(AudioVariant variant, double seconds) async {
    final song = _song, space = _student, session = _session;
    if (song == null || space == null || session == null) return;
    final target = Duration(milliseconds: (seconds * 1000).round());
    if (_player.playingFolderId == space.id &&
        _player.playingFileName == variant.file.name) {
      if (_player.duration > Duration.zero && target >= _player.duration) {
        _message('Таймкод выходит за длительность записи.');
        return;
      }
      await _player.seekAndPlay(target);
    } else {
      await _player.playVariant(
        _api,
        session,
        space.id,
        song,
        variant,
        startAt: target,
      );
    }
  }

  Future<void> _download(AudioVariant variant) async {
    final session = _session, space = _student;
    if (_fileBusy || session == null || space == null) return;
    final epoch = _epoch;
    setState(() => _fileBusy = true);
    try {
      final bytes = await _api.download(session, space.id, variant.file);
      if (!mounted || epoch != _epoch) return;
      final saved = await FilePicker.saveFile(
        fileName:
            '${_song?.title ?? 'Песня'} — ${space.name} — ${variant.displayName} — Сад звука.${variant.file.name.split('.').last}',
        bytes: bytes,
        dialogTitle: 'Сохранить аудиозапись',
      );
      if (saved != null && mounted) _message('Запись сохранена на устройстве');
    } on ApiFailure catch (e) {
      if (mounted) _message(e.message);
    } catch (_) {
      if (mounted) {
        _message(
          'Не удалось скачать запись. Проверьте интернет и свободное место.',
        );
      }
    } finally {
      if (mounted) setState(() => _fileBusy = false);
    }
  }

  Future<void> _uploadAudio({AudioVariant? replace}) async {
    final session = _session, space = _student, song = _song;
    if (_fileBusy || session?.isTeacher != true || space == null) return;
    final epoch = _epoch;
    setState(() => _fileBusy = true);
    try {
      final picked = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: const [
          'mp3',
          'wav',
          'm4a',
          'aac',
          'ogg',
          'flac',
          'opus',
          'webm',
        ],
      );
      if (picked == null || !mounted || epoch != _epoch) return;
      final ext = picked.name.split('.').last.toLowerCase();
      String? name;
      if (replace != null) {
        if (!replace.file.name.toLowerCase().endsWith('.$ext')) {
          _message(
            'Для замены выберите файл того же формата. Другой формат можно добавить отдельной дорожкой.',
          );
          return;
        }
        final ok = await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            title: const Text('Заменить аудиозапись?'),
            content: Text(replace.file.name),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(c, false),
                child: const Text('Отмена'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(c, true),
                child: const Text('Заменить'),
              ),
            ],
          ),
        );
        if (ok != true) return;
        name = replace.file.name;
      } else {
        final title = await _nameDialog(
          'Название новой дорожки',
          song == null ? '' : song.title,
        );
        if (title == null || !mounted) return;
        final kind = await showDialog<String>(
          context: context,
          builder: (c) => SimpleDialog(
            title: const Text('Тип записи'),
            children: [
              for (final item in {
                'minus': 'Минус',
                'plus': 'Плюс',
                'orig': 'Оригинал',
              }.entries)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(c, item.key),
                  child: Text(item.value),
                ),
            ],
          ),
        );
        if (kind == null) return;
        final label = await _nameDialog(
          'Пометка варианта (можно пустую)',
          '',
          allowEmpty: true,
        );
        if (label == null) return;
        name = buildFileName(title, kind, label, '.$ext');
      }
      if (!mounted || epoch != _epoch) return;
      setState(() => _fileBusy = true);
      final size = await picked.length();
      if (size != null) validateUploadSize(size);
      final bytes = await picked.readAsBytes();
      if (!mounted || epoch != _epoch) return;
      await _api.upload(
        session!,
        space.id,
        name,
        bytes,
        overwrite: replace != null,
        canContinue: () => mounted && epoch == _epoch,
      );
      if (mounted && epoch == _epoch) {
        _message('Аудиозапись сохранена');
        await _refresh(quiet: true);
      }
    } on ApiFailure catch (e) {
      if (mounted) _message(e.message);
    } catch (_) {
      if (mounted) {
        _message(
          'Не удалось загрузить запись. Проверьте список дорожек перед повтором.',
        );
      }
    } finally {
      if (mounted) setState(() => _fileBusy = false);
    }
  }

  Future<String?> _nameDialog(
    String title,
    String initial, {
    bool allowEmpty = false,
  }) async {
    String value = initial;
    return showDialog<String>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        content: TextFormField(
          initialValue: initial,
          autofocus: true,
          maxLength: 150,
          onChanged: (text) => value = text,
          decoration: const InputDecoration(labelText: 'Название'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () {
              if (allowEmpty || value.trim().isNotEmpty) {
                Navigator.pop(c, value.trim());
              }
            },
            child: const Text('Готово'),
          ),
        ],
      ),
    );
  }

  Future<void> _renameSpace() async {
    final session = _session, space = _student;
    if (session?.isTeacher != true || space == null) return;
    final name = await _nameDialog(
      'Имя ученика или название пространства',
      space.name,
    );
    if (name == null || name == space.name) return;
    try {
      await _api.teacherAction(session!, 'renameStudent', {
        'folder': space.id,
        'newName': name,
      });
      if (mounted) await _refresh(quiet: true);
    } on ApiFailure catch (e) {
      if (mounted) _message(e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final canBack =
        !_blocked &&
        (_songId != null ||
            (_session?.isTeacher == true && _studentId != null));
    return PopScope(
      canPop: !canBack && _player.presentation != PlayerPresentation.expanded,
      onPopInvokedWithResult: (didPop, result) {
        if (!didPop && _player.presentation == PlayerPresentation.expanded) {
          _player.reveal();
        } else if (!didPop && canBack) {
          _back();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          leading: BackButton(
            onPressed: () {
              if (_player.hasTrack &&
                  _player.presentation == PlayerPresentation.expanded) {
                _player.reveal();
              } else if (canBack) {
                _back();
              } else {
                _home();
              }
            },
          ),
          titleSpacing: 0,
          title: InkWell(
            onTap: _home,
            borderRadius: BorderRadius.circular(10),
            child: Semantics(
              button: true,
              label: 'На главную',
              child: LayoutBuilder(
                builder: (context, constraints) {
                  // Leave navigation and Aa/logout reachable on narrow screens at
                  // large interface scale instead of overflowing the brand mark.
                  if (constraints.maxWidth < 40) return const SizedBox.shrink();
                  return Row(
                    children: [
                      const GardenMark(size: 27),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          'Сад звука',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.headlineMedium
                              ?.copyWith(fontFamily: 'Cormorant', fontSize: 27),
                        ),
                      ),
                    ],
                  );
                },
              ),
            ),
          ),
          actions: [
            const EclipseThemeButton(),
            SizedBox(
              width: 44,
              child: IconButton(
                onPressed: () => showDisplaySettings(context),
                tooltip: 'Размер интерфейса',
                icon: const FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text('Aa', style: TextStyle(fontSize: 18)),
                ),
              ),
            ),
            if (_session != null) ...[
              if (MediaQuery.sizeOf(context).width >= 300)
                IconButton(
                  onPressed: () => _refresh(),
                  tooltip: 'Обновить материалы',
                  icon: const Icon(Icons.refresh_rounded),
                ),
              IconButton(
                onPressed: _session?.isAccount == true ? _profile : _logout,
                tooltip: _session?.isAccount == true ? 'Мой аккаунт' : 'Выйти',
                icon: Icon(
                  _session?.isAccount == true
                      ? Icons.account_circle_outlined
                      : Icons.logout_rounded,
                ),
              ),
            ],
          ],
        ),
        body: SafeArea(
          bottom: false,
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _session == null
              ? _loginView()
              : _library == null || _blocked
              ? _statusView()
              : LayoutBuilder(
                  builder: (context, constraints) {
                    final available = constraints.maxHeight;
                    final compact = available < 600;
                    final bottomInset = MediaQuery.paddingOf(context).bottom;
                    final errorHeight = _error == null
                        ? 0.0
                        : (available * .15).clamp(24.0, 80.0);
                    final room = available - (compact ? 0 : 140) - errorHeight;
                    final showPlayer =
                        _player.hasTrack && available > bottomInset + 80;
                    final playerMaximum = (compact ? available : room - 64)
                        .clamp(
                          (30 + bottomInset).clamp(0, available),
                          available,
                        )
                        .toDouble();
                    return Column(
                      children: [
                        if (_fileBusy) const LinearProgressIndicator(),
                        if (!compact)
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 20),
                            child: Align(
                              alignment: Alignment.centerLeft,
                              child: Wrap(
                                spacing: 8,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  if (_session != null)
                                    MetronomeButton(
                                      controller: _metronome!,
                                      onPressed: _showMetronome,
                                    ),
                                ],
                              ),
                            ),
                          ),
                        if (_error != null)
                          ConstrainedBox(
                            constraints: BoxConstraints(maxHeight: errorHeight),
                            child: SingleChildScrollView(
                              child: MaterialBanner(
                                content: Text(_error!),
                                actions: [
                                  TextButton(
                                    onPressed: () => _refresh(),
                                    child: const Text('Повторить'),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        Expanded(
                          child: _song == null
                              ? _libraryView(showTools: compact)
                              : _songView(_song!, showTools: compact),
                        ),
                        if (showPlayer)
                          SongsPlayerSheet(
                            controller: _player,
                            compact: compact,
                            bottomInset: bottomInset,
                            maximumHeight: playerMaximum,
                            workingHeight: compact
                                ? (132 + bottomInset)
                                      .clamp(30.0, playerMaximum)
                                      .toDouble()
                                : available * .46,
                            onPitch: _pitchPanel,
                            onSelectVariant: (variant) {
                              final session = _session,
                                  song = _player.playingSong;
                              final folder = _player.playingFolderId;
                              if (session == null ||
                                  song == null ||
                                  folder == null ||
                                  _blocked) {
                                return;
                              }
                              unawaited(
                                _player.playVariant(
                                  _api,
                                  session,
                                  folder,
                                  song,
                                  variant,
                                  startAt: _player.position,
                                  autoplay: _player.isPlaying,
                                  preservePresentation: true,
                                ),
                              );
                            },
                            readingStyle: readingFonts[_readingFont],
                            onReturnToSong: () {
                              final id = _player.playingFolderId;
                              final key = _player.playingSongKey;
                              if (id == null || key == null) return;
                              setState(() {
                                _studentId = id;
                                _songId = key;
                              });
                              final playing = _song;
                              if (playing != null) _openSong(playing);
                            },
                          ),
                      ],
                    );
                  },
                ),
        ),
      ),
    );
  }

  Widget _loginView() => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Center(child: GardenMark(size: 48)),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _accountLogin,
              icon: const Icon(Icons.mail_outline),
              label: const Text('Войти в аккаунт'),
            ),
            const SizedBox(height: 8),
            Text(
              'Место, где растёт\nтвой голос',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.headlineLarge,
            ),
            const SizedBox(height: 16),
            const Text(
              'Вставьте свою личную ссылку. Песни и материалы будут те же, что на сайте.',
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _link,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              keyboardType: TextInputType.url,
              textInputAction: TextInputAction.go,
              onSubmitted: (_) => _login(),
              decoration: const InputDecoration(
                labelText: 'Личная ссылка',
                prefixIcon: Icon(Icons.link),
              ),
            ),
            if (_personalAccounts.isNotEmpty)
              TextButton.icon(
                onPressed: _choosePersonal,
                icon: const Icon(Icons.switch_account_outlined),
                label: const Text('Личные входы'),
              ),
            if (_pendingGroup != null)
              TextButton(
                onPressed: _logout,
                child: const Text('Выйти и забыть входы'),
              ),
            CheckboxListTile(
              value: _remember,
              onChanged: (v) => setState(() => _remember = v ?? true),
              title: const Text('Запомнить вход на этом устройстве'),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Text(
                  _error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ),
            FilledButton.icon(
              onPressed: _login,
              icon: const Icon(Icons.arrow_forward),
              label: const Padding(
                padding: EdgeInsets.all(14),
                child: Text('Открыть мои материалы'),
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              'Личная ссылка открывает доступ к вашим материалам. Не передавайте её другим.',
              style: TextStyle(fontSize: 12),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    ),
  );
  Widget _statusView() => _session?.mfaRequired == true
      ? Center(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.all(24),
            children: [
              const Icon(Icons.security_outlined, size: 48),
              const SizedBox(height: 16),
              const Text(
                'Для кабинета преподавателя нужна двухэтапная защита. Подтвердите вход или настройте приложение-аутентификатор.',
                textAlign: TextAlign.center,
              ),
              FilledButton(
                onPressed: _completeMfa,
                child: const Text('Подтвердить защищённый вход'),
              ),
              TextButton(
                onPressed: _profile,
                child: const Text('Аккаунт и прежний кабинет'),
              ),
            ],
          ),
        )
      : Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  _blocked ? Icons.lock_outline : Icons.cloud_off_outlined,
                  size: 48,
                ),
                const SizedBox(height: 20),
                Text(
                  _error ?? 'Не удалось открыть библиотеку.',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),
                FilledButton(
                  onPressed: () => _refresh(),
                  child: const Text('Проверить снова'),
                ),
                TextButton(
                  onPressed: _logout,
                  child: const Text('Войти по другой ссылке'),
                ),
              ],
            ),
          ),
        );
  Widget _practiceTools() => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Wrap(
      spacing: 8,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        if (MediaQuery.sizeOf(context).width < 300)
          IconButton(
            onPressed: () => _refresh(),
            tooltip: 'Обновить материалы',
            icon: const Icon(Icons.refresh_rounded),
          ),
        if (_session != null)
          MetronomeButton(controller: _metronome!, onPressed: _showMetronome),
      ],
    ),
  );

  List<Song> _orderedSongs(Student student) {
    final order =
        _songOrders['${_session?.key}/${student.id}'] ?? student.songOrder;
    return sortSongsForView(student.songs, mode: _songSort, manualOrder: order);
  }

  Future<void> _reorderSongs(Student student, int from, int to) async {
    final session = _session;
    if (session == null ||
        _blocked ||
        _orderBusy ||
        _songSort != 'manual' ||
        _query.trim().isNotEmpty) {
      return;
    }
    final songs = _orderedSongs(student), epoch = _epoch;
    if (from < 0 || from >= songs.length || to < 0 || to > songs.length) return;
    if (to > from) to--;
    if (from == to) return;
    final key = '${session.key}/${student.id}', previous = _songOrders[key];
    final item = songs.removeAt(from);
    songs.insert(to, item);
    setState(() {
      _orderBusy = true;
      _songOrderRevision++;
      _songOrders[key] = songs.map((s) => s.key).toList();
    });
    try {
      await _api.setSongOrder(session, student.id, _songOrders[key]!);
    } catch (_) {
      if (mounted && epoch == _epoch) {
        setState(() {
          if (previous == null) {
            _songOrders.remove(key);
          } else {
            _songOrders[key] = previous;
          }
        });
        _message('Порядок не сохранился. Проверь соединение и повтори.');
      }
    } finally {
      if (mounted && epoch == _epoch) setState(() => _orderBusy = false);
    }
  }

  Widget _libraryView({bool showTools = false}) {
    if (_session?.isAccount == true &&
        _session?.isTeacher == false &&
        _library!.students.isEmpty) {
      return RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(20),
          children: [
            if (showTools) _practiceTools(),
            Text(
              'Ваш аккаунт готов',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 12),
            const Text(
              'Преподаватель ещё не добавил вам пространства. Сообщите ему вашу подтверждённую почту или имя в аккаунте. После добавления нажмите «Обновить материалы».',
            ),
            TextButton.icon(
              onPressed: _profile,
              icon: const Icon(Icons.account_circle_outlined),
              label: const Text('Мой аккаунт и приглашения'),
            ),
          ],
        ),
      );
    }
    final student = _student;
    final query = songKey(_query);
    final songs = student == null
        ? null
        : _orderedSongs(student)
              .where((s) => songKey(s.title).contains(query))
              .toList();
    final students = _library!.students.where(
      (s) => s.isArchived == _archive && songKey(s.name).contains(query),
    );
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          if (showTools) _practiceTools(),
          if (_session?.isAccount != true)
            TextButton.icon(
              onPressed: _accountLogin,
              icon: const Icon(Icons.account_circle_outlined),
              label: const Text('Войти в аккаунт'),
            ),
          if (_session?.isAccount == true && _library!.students.isEmpty) ...[
            Text(
              'Ваш аккаунт готов',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 12),
            const Text(
              'Преподаватель ещё не добавил вам пространства. Сообщите ему вашу подтверждённую почту или имя в аккаунте. После добавления нажмите «Обновить материалы».',
            ),
            TextButton.icon(
              onPressed: _profile,
              icon: const Icon(Icons.account_circle_outlined),
              label: const Text('Мой аккаунт и приглашения'),
            ),
          ],
          if (_session?.isTeacher == false) _spaceSelector(),
          if (_session?.isTeacher == false && _session?.isAccount != true)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: _choosePersonal,
                icon: const Icon(Icons.switch_account_outlined),
                label: const Text('Личные входы'),
              ),
            ),
          _eyebrow(student == null ? 'КАБИНЕТ ПРЕПОДАВАТЕЛЯ' : 'МОЙ РЕПЕРТУАР'),
          const SizedBox(height: 10),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(
                child: Text(
                  student?.name ?? 'Пространства учеников',
                  style: Theme.of(context).textTheme.headlineLarge,
                ),
              ),
              if (student != null) ...[
                const SizedBox(width: 12),
                _spaceMenu(student),
              ],
            ],
          ),
          const SizedBox(height: 8),
          Text(
            student == null
                ? 'Песни, голоса и маленькие открытия'
                : '${songCount(student.songs.length)} · материалы для занятий',
          ),
          if (student?.isArchived == true)
            const Text('В архиве · ученику доступ закрыт'),
          if (student != null) _spaceActions(student),
          const SizedBox(height: 20),
          if (student == null && _session?.isTeacher == true)
            Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: Row(
                children: [
                  if (_homeSearchExpanded ||
                      MediaQuery.sizeOf(context).width < 300)
                    IconButton.filled(
                      onPressed: _addStudent,
                      tooltip: 'Добавить ученика',
                      icon: const Icon(Icons.person_add_alt_1),
                    )
                  else
                    Expanded(
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: FilledButton.icon(
                          onPressed: _addStudent,
                          icon: const Icon(Icons.person_add_alt_1),
                          label: const Text('Добавить ученика'),
                        ),
                      ),
                    ),
                  const SizedBox(width: 8),
                  Expanded(child: _inlineSearch(home: true)),
                ],
              ),
            ),
          if (student == null && _session?.isTeacher == true)
            Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: false, label: Text('Ученики')),
                  ButtonSegment(value: true, label: Text('Архив')),
                ],
                selected: {_archive},
                onSelectionChanged: (values) =>
                    setState(() => _archive = values.first),
              ),
            ),
          const SizedBox(height: 20),
          if (student != null) ...[
            if (songs!.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('Песен пока нет или ничего не найдено.'),
              ),
            ReorderableListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              buildDefaultDragHandles: false,
              itemCount: songs.length,
              onReorderItem: (from, to) {
                if (!_orderBusy &&
                    _query.trim().isEmpty &&
                    _songSort == 'manual') {
                  _reorderSongs(student, from, to > from ? to + 1 : to);
                }
              },
              itemBuilder: (context, index) {
                final song = songs[index];
                return Card(
                  key: ValueKey('song-row-${song.key}'),
                  margin: const EdgeInsets.symmetric(vertical: 4),
                  child: ListTile(
                    dense: true,
                    minVerticalPadding: 8,
                    contentPadding: const EdgeInsets.only(left: 8, right: 4),
                    leading: _songSort != 'manual'
                        ? null
                        : ReorderableDragStartListener(
                            index: index,
                            enabled:
                                !_orderBusy &&
                                _query.trim().isEmpty &&
                                _songSort == 'manual',
                            child: Opacity(
                              opacity: _songSort == 'manual' ? 1 : .35,
                              child: const SizedBox(
                                width: 36,
                                height: 44,
                                child: Tooltip(
                                  message: 'Перетащить песню',
                                  child: Icon(Icons.drag_indicator, size: 20),
                                ),
                              ),
                            ),
                          ),
                    title: Text(
                      song.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontFamily: 'Lora',
                        fontSize: 15,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    subtitle: Text(
                      '${audioTrackCount(song.variants.length)}${song.lyricsFile != null ? ' · текст' : ''}${(song.meta['translation']?.toString().trim() ?? '').isNotEmpty ? ' · перевод' : ''}',
                      style: const TextStyle(fontSize: 11),
                    ),
                    trailing: PopupMenuButton<String>(
                      tooltip: 'Порядок песни',
                      enabled:
                          !_orderBusy &&
                          _query.trim().isEmpty &&
                          _songSort == 'manual',
                      onSelected: (value) => _reorderSongs(
                        student,
                        index,
                        value == 'up' ? index - 1 : index + 2,
                      ),
                      itemBuilder: (_) => [
                        PopupMenuItem(
                          value: 'up',
                          enabled: index > 0,
                          child: const Text('Переместить выше'),
                        ),
                        PopupMenuItem(
                          value: 'down',
                          enabled: index < songs.length - 1,
                          child: const Text('Переместить ниже'),
                        ),
                      ],
                    ),
                    onTap: () => _openSong(song),
                  ),
                );
              },
            ),
          ] else ...[
            if (students.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('Здесь пока пусто.'),
              ),
            for (final item in students)
              Card(
                child: ListTile(
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 18,
                    vertical: 12,
                  ),
                  leading: CircleAvatar(
                    child: Text(
                      item.name.isEmpty ? '♪' : item.name.characters.first,
                    ),
                  ),
                  title: Text(
                    item.name,
                    style: Theme.of(context).textTheme.headlineMedium
                        ?.copyWith(fontSize: 19),
                  ),
                  subtitle: Text(songCount(item.songs.length)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => _selectSpace(item.id),
                ),
              ),
          ],
        ],
      ),
    );
  }

  Widget _songView(Song song, {bool showTools = false}) => ListView(
    padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
    children: [
      if (showTools) _practiceTools(),
      if (_session?.isTeacher == false) _spaceSelector(),
      Row(
        children: [
          Expanded(child: _eyebrow(_student?.name ?? '')),
          IconButton(
            tooltip: 'Поделиться пространством',
            icon: const Icon(Icons.share_outlined),
            onPressed: _shareSpace,
          ),
        ],
      ),
      const SizedBox(height: 8),
      Text(
        song.title,
        style: Theme.of(context).textTheme.headlineMedium
            ?.copyWith(fontSize: 26, height: 1.25),
      ),
      if ((song.meta['author']?.toString().trim() ?? '').isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 4, bottom: 4),
          child: Text(
            'Автор — ${song.meta['author']}',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
        ),
      _impulseBlock(song),
      Wrap(
        spacing: 8,
        children: [
          TextButton.icon(
            onPressed: _lyricsLoading ? null : _editSong,
            icon: const Icon(Icons.edit_outlined),
            label: const Text('Изменить'),
          ),
          TextButton.icon(
            onPressed: _lyrics == null ? null : _editTimings,
            icon: const Icon(Icons.schedule),
            label: const Text('Таймкоды'),
          ),
          if (_session?.isTeacher == true)
            TextButton.icon(
              onPressed: _fileBusy ? null : () => _uploadAudio(),
              icon: const Icon(Icons.upload_file),
              label: const Text('Добавить дорожку'),
            ),
        ],
      ),
      const SizedBox(height: 20),
      for (final variant in song.variants) _variantTile(song, variant),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: _session?.isTeacher == true
                    ? TextButton.icon(
                        onPressed: _fileBusy ? null : () => _uploadPdf(song),
                        icon: const Icon(Icons.picture_as_pdf_outlined),
                        label: const Text('Добавить PDF'),
                      )
                    : const SizedBox.shrink(),
              ),
            ),
            const SizedBox(width: 8),
            if (_lyrics != null)
              IconButton(
                tooltip: 'Шрифт текста',
                icon: const Icon(Icons.font_download_outlined),
                onPressed: _showReadingFont,
              ),
          ],
        ),
      ),
      for (final file in song.pdfs)
        Card(
          child: ListTile(
            leading: const Icon(Icons.picture_as_pdf_outlined),
            title: Text(file.name),
            onTap: () => Navigator.push(
              context,
              MaterialPageRoute(
                builder: (_) => SongsPdfReader(
                  api: _api,
                  session: _session!,
                  folder: _student!.id,
                  file: file,
                ),
              ),
            ),
            trailing: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (_session?.isTeacher == true)
                  IconButton(
                    tooltip: 'Удалить PDF',
                    icon: const Icon(Icons.delete_outline),
                    onPressed: () => _deletePdf(file),
                  ),
                IconButton(
                  tooltip: 'Скачать PDF',
                  icon: const Icon(Icons.download_outlined),
                  onPressed: () async {
                    final session = _session;
                    final epoch = _epoch;
                    if (session == null) return;
                    try {
                      final bytes = await _api.download(
                        session,
                        _student!.id,
                        file,
                      );
                      if (!mounted || epoch != _epoch || _session != session) {
                        return;
                      }
                      await FilePicker.saveFile(
                        fileName: file.name,
                        bytes: bytes,
                      );
                    } catch (_) {
                      if (mounted && epoch == _epoch) {
                        _message('Не удалось скачать PDF.');
                      }
                    }
                  },
                ),
              ],
            ),
          ),
        ),
      if (song.variants.isEmpty)
        const Text('Для этой песни пока добавлен только текст.'),
      if (_lyricsLoading)
        const Padding(
          padding: EdgeInsets.all(20),
          child: Center(child: CircularProgressIndicator()),
        ),
      AnimatedBuilder(
        animation: _player,
        builder: (context, _) => SongReadingPane(
          player: _player.playingFolderId == _student?.id ? _player : null,
          key: ValueKey('reading-${_student?.id}-${song.key}'),
          song: song,
          text: _lyrics,
          style: readingFonts[_readingFont],
          onSeek: _playTimedLine,
        ),
      ),
      for (final entry in {'notes': 'Заметки'}.entries)
        if ((song.meta[entry.key] ?? '').toString().trim().isNotEmpty)
          _textCard(
            entry.value,
            song.meta[entry.key].toString(),
            formatted: entry.key == 'translation',
          ),
    ],
  );
  Future<void> _showReadingFont() => showDialog<void>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: const Text('Шрифт текста'),
      scrollable: true,
      content: StatefulBuilder(
        builder: (context, update) => SizedBox(
          width: 280,
          child: GardenSelect<String>(
            key: ValueKey('reading-font-$_readingFont'),
            initialValue: _readingFont,
            isExpanded: true,
            decoration: const InputDecoration(),
            selectedItemBuilder: (_) => [
              for (final name in readingFonts.keys)
                Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 16, height: 1.15),
                  ),
                ),
            ],
            items: [
              for (final name in readingFonts.keys)
                DropdownMenuItem(
                  value: name,
                  child: Text(
                    name,
                    style: readingFonts[name]?.copyWith(
                      height: 1.15,
                      fontSize: 16,
                    ),
                  ),
                ),
            ],
            onChanged: (value) {
              if (value != null) {
                setState(() => _readingFont = value);
                update(() {});
                const keys = {
                  'Современный': 'modern',
                  'Изящный': 'garden',
                  'Книжный': 'book',
                  'Простой': 'clear',
                  'Просторный': 'spacious',
                  'Классический': 'times',
                  'Моноширинный': 'mono',
                  'Контрастный': 'rounded',
                };
                if (_session != null) {
                  unawaited(
                    _api.setReadingFont(_session!, keys[value]!).catchError((
                      _,
                    ) {
                      _message('Не удалось синхронизировать шрифт.');
                    }),
                  );
                }
              }
            },
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialogContext),
          child: const Text('Готово'),
        ),
      ],
    ),
  );

  Widget _inlineSearch({bool home = false}) {
    final expanded = home ? _homeSearchExpanded : _songSearchExpanded;
    return LayoutBuilder(
      builder: (context, box) {
        final width = (box.maxWidth - 56).clamp(0.0, box.maxWidth);
        return Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            const Spacer(),
            AnimatedContainer(
              key: ValueKey(home ? 'home-inline-search' : 'song-inline-search'),
              duration: const Duration(milliseconds: 260),
              curve: Curves.easeInOutCubic,
              width: expanded ? width : 0,
              height: 48,
              clipBehavior: Clip.hardEdge,
              decoration: const BoxDecoration(),
              child: expanded
                  ? OverflowBox(
                      minWidth: width,
                      maxWidth: width,
                      alignment: Alignment.centerRight,
                      child: TextField(
                        key: ValueKey('search-$_studentId'),
                        onChanged: (value) => setState(() => _query = value),
                        decoration: InputDecoration(
                          hintText: home ? 'Найти ученика' : 'Найти песню',
                          isDense: true,
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 12,
                          ),
                        ),
                      ),
                    )
                  : null,
            ),
            const SizedBox(width: 8),
            IconButton(
              tooltip: home ? 'Поиск учеников' : 'Поиск песен',
              isSelected: expanded,
              onPressed: () => setState(() {
                if (home) {
                  _homeSearchExpanded = !expanded;
                } else {
                  _songSearchExpanded = !expanded;
                }
                if (expanded) _query = '';
              }),
              icon: const Icon(Icons.search),
            ),
          ],
        );
      },
    );
  }

  Widget _spaceActions(Student student) => Row(
    children: [
      Expanded(child: _inlineSearch()),
      const SizedBox(width: 8),
      PopupMenuButton<String>(
        key: ValueKey('song-sort-$_songSort'),
        tooltip: 'Сортировка',
        icon: const RightSortIcon(),
        enabled: !_orderBusy,
        onSelected: (value) => setState(() => _songSort = value),
        itemBuilder: (_) => [
          for (final entry in const {
            'newest': 'Сначала новые',
            'alphabet': 'По алфавиту',
            'manual': 'Мой порядок',
          }.entries)
            CheckedPopupMenuItem(
              value: entry.key,
              checked: _songSort == entry.key,
              child: Text(entry.value),
            ),
        ],
      ),
    ],
  );

  Widget _spaceMenu(Student student) => PopupMenuButton<String>(
    tooltip: 'Действия пространства',
    iconSize: 28,
    icon: const Icon(Icons.menu_rounded),
    onSelected: (value) {
      if (value == 'share') _shareSpace();
      if (value == 'rename') _renameSpace();
      if (value == 'archive') _archiveSpace(student);
      if (value == 'add') _uploadAudio();
    },
    itemBuilder: (_) => [
      const PopupMenuItem(
        value: 'share',
        child: Text('Поделиться пространством'),
      ),
      if (_session?.isTeacher == true) ...[
        const PopupMenuItem(value: 'rename', child: Text('Изменить имя')),
        PopupMenuItem(
          value: 'archive',
          child: Text(student.isArchived ? 'Восстановить доступ' : 'В архив'),
        ),
        PopupMenuItem(
          value: 'add',
          enabled: !_fileBusy,
          child: const Text('Добавить песню'),
        ),
      ],
    ],
  );

  Widget _impulseBlock(Song song) {
    final value = song.meta['impulse']?.toString().trim() ?? '';
    final editable =
        _session?.isTeacher == false &&
        _student?.id == _library?.personalSpaceId &&
        _student?.kind == 'individual';
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            children: [
              Tooltip(
                message: impulseHint,
                triggerMode: TooltipTriggerMode.tap,
                child: Text(
                  'ИМПУЛЬС ⓘ',
                  style: TextStyle(
                    color: Theme.of(context).colorScheme.primary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              Text(value.isEmpty ? 'ещё не вписан' : value),
              if (editable)
                TextButton(
                  onPressed: () => _editImpulse(song),
                  child: Text(value.isEmpty ? 'Вписать' : 'Изменить импульс'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _editImpulse(Song song) async {
    final session = _session, student = _student;
    final epoch = _epoch;
    if (session == null || student == null || _blocked) return;
    final saved = await showDialog<bool>(
      context: context,
      builder: (_) => ImpulseEditor(
        initial: song.meta['impulse']?.toString() ?? '',
        save: (value) => _api.saveImpulse(session, student.id, song.key, value),
      ),
    );
    if (saved == true && mounted && epoch == _epoch) {
      await _refresh(quiet: true);
    }
  }

  Widget _spaceSelector() {
    final spaces = _library!.students;
    if (spaces.length < 2) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: GardenSelect<String>(
        key: ValueKey('space-selector-$_studentId'),
        initialValue: spaces.any((space) => space.id == _studentId)
            ? _studentId
            : null,
        isExpanded: true,
        menuMaxHeight: MediaQuery.sizeOf(context).height * .6,
        decoration: const InputDecoration(labelText: 'Мои пространства'),
        items: [
          for (final space in spaces)
            DropdownMenuItem(
              value: space.id,
              child: Text(
                '${space.name} · ${space.kindLabel}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            ),
        ],
        selectedItemBuilder: (context) => [
          for (final space in spaces)
            Align(
              alignment: Alignment.centerLeft,
              child: Text(
                '${space.name} · ${space.kindLabel}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
        ],
        onChanged: (id) {
          if (id != null) _selectSpace(id);
        },
      ),
    );
  }

  Widget _eyebrow(String text) => Text(
    text.toUpperCase(),
    style: TextStyle(
      color: Theme.of(context).colorScheme.onSurfaceVariant,
      letterSpacing: 1.4,
      fontSize: 10,
      fontWeight: FontWeight.w700,
    ),
  );

  Widget _variantTile(Song song, AudioVariant variant) {
    final compact = MediaQuery.sizeOf(context).width < 360;
    final palette = variantPalette(variant.kind, Theme.of(context).brightness);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Material(
        color: palette.fill,
        borderRadius: BorderRadius.circular(14),
        child: ListTile(
          minLeadingWidth: 30,
          horizontalTitleGap: 8,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 4,
          ),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
          leading: Icon(
            _player.playingFolderId == _studentId &&
                    _player.playingFileName == variant.file.name &&
                    _player.isPlaying
                ? Icons.pause_circle_outline
                : Icons.play_circle_outline,
            color: palette.ink,
            size: 30,
          ),
          title: Text(
            variant.displayName,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: palette.ink,
              fontWeight: FontWeight.w600,
              fontSize: 14,
              height: 1.3,
            ),
          ),
          subtitle: Text(
            variant.kind == 'plus'
                ? 'С вокалом'
                : variant.kind == 'orig'
                ? 'Исходная запись'
                : 'Поёшь самостоятельно',
            style: TextStyle(color: palette.ink, fontSize: 12),
          ),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Builder(
                builder: (anchor) => IconButton(
                  style: IconButton.styleFrom(
                    minimumSize: const Size(40, 40),
                    maximumSize: const Size(40, 40),
                    padding: const EdgeInsets.all(4),
                  ),
                  tooltip: 'Сведения о записи',
                  icon: Icon(
                    Icons.settings_outlined,
                    size: 20,
                    color: palette.ink,
                  ),
                  onPressed: () {
                    final box = anchor.findRenderObject()! as RenderBox;
                    final overlay =
                        Overlay.of(anchor).context.findRenderObject()!
                            as RenderBox;
                    final point = box.localToGlobal(
                      Offset.zero,
                      ancestor: overlay,
                    );
                    showMenu<void>(
                      context: context,
                      position: RelativeRect.fromRect(
                        Rect.fromLTWH(
                          point.dx,
                          point.dy + box.size.height,
                          box.size.width,
                          0,
                        ),
                        Offset.zero & overlay.size,
                      ),
                      items: [
                        PopupMenuItem<void>(
                          enabled: false,
                          child: SizedBox(
                            width: 260,
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'Сведения · ${variant.displayName}',
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 12),
                                TrackAnalysis(
                                  api: _api,
                                  session: _session!,
                                  folder: _student!.id,
                                  song: song,
                                  variant: variant,
                                  onRefresh: () => _refresh(quiet: true),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ),
              if (!compact)
                IconButton(
                  tooltip: 'Скачать запись',
                  onPressed: _fileBusy ? null : () => _download(variant),
                  icon: Icon(Icons.download_outlined, color: palette.ink),
                ),
              if (_session?.isTeacher == true || compact)
                PopupMenuButton<String>(
                  style: IconButton.styleFrom(
                    minimumSize: const Size(40, 40),
                    maximumSize: const Size(40, 40),
                    padding: const EdgeInsets.all(4),
                  ),
                  tooltip: 'Действия с дорожкой',
                  onSelected: (value) {
                    if (value == 'download') _download(variant);
                    if (value == 'replace') _uploadAudio(replace: variant);
                  },
                  itemBuilder: (_) => [
                    const PopupMenuItem(
                      value: 'download',
                      child: Text('Скачать запись'),
                    ),
                    if (_session?.isTeacher == true)
                      const PopupMenuItem(
                        value: 'replace',
                        child: Text('Заменить аудиофайл'),
                      ),
                  ],
                ),
            ],
          ),
          onTap: () {
            if (_player.playingFolderId == _studentId &&
                _player.playingFileName == variant.file.name) {
              _player.togglePlayback();
            } else {
              _player.playVariant(_api, _session!, _student!.id, song, variant);
            }
          },
        ),
      ),
    );
  }

  Widget _textCard(String title, String text, {bool formatted = false}) => Card(
    child: Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 12),
          if (formatted)
            FormattedLyrics(text)
          else
            SelectableText(
              text,
              style: const TextStyle(height: 1.7, fontSize: 16),
            ),
        ],
      ),
    ),
  );
  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    SpaceLinks.instance.onLink = null;
    _timer?.cancel();
    _epoch++;
    _textEpoch++;
    _link.dispose();
    _player.removeListener(_playerChanged);
    _player.dispose();
    _metronome?.dispose();
    if (widget.api == null) _api.close();
    super.dispose();
  }
}

class RightSortIcon extends StatelessWidget {
  const RightSortIcon({super.key});
  @override
  Widget build(BuildContext context) => CustomPaint(
    size: const Size(24, 24),
    painter: _RightSortPainter(
      IconTheme.of(context).color ?? Theme.of(context).colorScheme.onSurface,
    ),
  );
}

class _RightSortPainter extends CustomPainter {
  const _RightSortPainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < 3; i++) {
      canvas.drawLine(
        Offset((4 + i * 6) * size.width / 24, (6 + i * 6) * size.height / 24),
        Offset(22 * size.width / 24, (6 + i * 6) * size.height / 24),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_RightSortPainter old) => old.color != color;
}
