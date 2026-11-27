import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:http/http.dart' as http;
import 'package:unorm_dart/unorm_dart.dart' as unorm;

// The stable named HTTPS endpoint is shared with the website. Personal links
// containing the legacy IP remain valid; access keys and ticket signatures do
// not depend on the hostname.
const serverOrigin = 'https://sadzvuka.ru';
const maxUploadBytes = 1073741824;
void validateUploadSize(int size) {
  if (size < 1 || size > maxUploadBytes) {
    throw const ApiFailure(413, 'Допустим файл до 1 ГБ.');
  }
}

List<double> decodeBeatGrid(Object? value) {
  final result = <double>[];
  if (value is String) {
    if (value.length >= 20000 || !RegExp(r'^-?\d+(,-?\d+)*$').hasMatch(value)) {
      return result;
    }
    var milliseconds = 0;
    for (final delta in value.split(',')) {
      final number = int.tryParse(delta);
      if (number == null) return [];
      milliseconds += number;
      if (milliseconds >= 0) result.add(milliseconds / 1000);
    }
  } else if (value is List) {
    for (final entry in value) {
      if (entry is! num) return [];
      result.add(entry.toDouble());
    }
  }
  if (result.length > 20000) return [];
  for (var i = 0; i < result.length; i++) {
    if (!result[i].isFinite ||
        result[i] < 0 ||
        result[i] > 86400 ||
        (i > 0 && result[i] <= result[i - 1])) {
      return [];
    }
  }
  return result;
}

String encodeBeatGrid(List<double> beats) {
  if (decodeBeatGrid(beats).length != beats.length) {
    throw const ApiFailure(400, 'Некорректная сетка долей.');
  }
  var previous = 0;
  final result = beats
      .map((time) {
        final now = (time * 1000).round();
        final delta = now - previous;
        previous = now;
        return delta;
      })
      .join(',');
  if (result.length >= 20000) {
    throw const ApiFailure(400, 'Сетка долей слишком длинная.');
  }
  return result;
}

bool trustedMaterialUri(Uri? uri, Set<String> paths) =>
    uri != null &&
    uri.scheme == 'https' &&
    const {
      '135.106.183.211',
      'sadzvuka.ru',
      'www.sadzvuka.ru',
    }.contains(uri.host) &&
    (!uri.hasPort || uri.port == 443) &&
    uri.userInfo.isEmpty &&
    uri.fragment.isEmpty &&
    paths.contains(uri.path) &&
    uri.queryParameters['token']?.isNotEmpty == true;

Uri? canonicalMaterialUri(Uri? uri, Set<String> paths) {
  if (!trustedMaterialUri(uri, paths)) return null;
  // Validate BEFORE rewriting: never turn a foreign/HTTP/credentialed URL into
  // a trusted destination. Uri.replace keeps the signed query encoding/order.
  return uri!.replace(scheme: 'https', host: 'sadzvuka.ru', port: 443);
}

String pdfUploadName(String title, String original) {
  final label = original
      .replaceFirst(RegExp(r'\.pdf$', caseSensitive: false), '')
      .replaceAll(RegExp(r'[()\\/:*?"<>|]'), ' ')
      .trim();
  return '$title (${label.isEmpty ? 'документ' : label.substring(0, label.length.clamp(0, 45))}).pdf';
}

String buildFileName(String title, String kind, String label, String ext) {
  final suffix = label.trim();
  if (kind == 'orig') {
    return '${title.trim()} (${suffix.isEmpty ? 'оригинал' : suffix})$ext';
  }
  return '${title.trim()} ${kind == 'plus' ? '+' : '-'}${suffix.isEmpty ? '' : ' ($suffix)'}$ext';
}

/// A personal link's route. Never includes the original URL in diagnostics.
class Session {
  const Session({
    required this.key,
    required this.mode,
    this.folder,
    this.song,
    this.archive = false,
    this.label,
    this.sessionToken,
    this.user,
    this.mfaEnabled = false,
    this.mfaRequired = false,
  });
  final String? label;
  final String? sessionToken;
  final Map<String, dynamic>? user;
  final bool mfaEnabled, mfaRequired;
  bool get isAccount => sessionToken != null;
  factory Session.account(
    String token,
    Map<String, dynamic> user, {
    bool mfaEnabled = false,
    bool mfaRequired = false,
  }) => Session(
    key: 'account:${user['id']}',
    mode: user['role'] == 'teacher' ? 't' : 's',
    sessionToken: token,
    user: Map<String, dynamic>.unmodifiable(user),
    mfaEnabled: mfaEnabled,
    mfaRequired: mfaRequired,
  );
  final String key;
  final String mode;
  final String? folder;
  final String? song;
  final bool archive;
  bool get isTeacher => mode == 't';

  factory Session.parse(String input) {
    const message = 'Вставьте личную ссылку Songs целиком.';
    try {
      // Uri.parse repairs malformed percent escapes; the website rejects them.
      if (RegExp(r'%(?![0-9a-fA-F]{2})').hasMatch(input)) {
        throw const FormatException(message);
      }
      final uri = Uri.parse(input.trim());
      final trusted =
          uri.scheme == 'https' &&
          uri.userInfo.isEmpty &&
          (!uri.hasPort || uri.port == 443) &&
          (((uri.host == '135.106.183.211' ||
                      uri.host == 'sadzvuka.ru' ||
                      uri.host == 'www.sadzvuka.ru') &&
                  (uri.path.isEmpty || uri.path == '/')) ||
              (uri.host == 'ekaterinasutova11-source.github.io' &&
                  (uri.path == '/songs/' || uri.path == '/songs')));
      if (!trusted) throw const FormatException(message);
      final route = uri.fragment.replaceFirst(RegExp(r'^/?'), '');
      final archive = RegExp(r'^t/([\w-]{8,})/archive$').firstMatch(route);
      if (archive != null) {
        return Session(key: archive[1]!, mode: 't', archive: true);
      }
      final match = RegExp(
        r'^([ts])/([\w-]{8,})(?:/(s|space)/([^/]+))?(?:/song/([^/]+))?$',
      ).firstMatch(route);
      if (match == null ||
          (match[1] == 's' && match[3] == 's') ||
          (match[1] == 't' && match[3] == 'space')) {
        throw const FormatException(message);
      }
      return Session(
        key: match[2]!,
        mode: match[1]!,
        folder: match[4] == null ? null : Uri.decodeComponent(match[4]!),
        song: match[5] == null ? null : Uri.decodeComponent(match[5]!),
      );
    } catch (_) {
      throw const FormatException(message);
    }
  }

  Map<String, dynamic> toJson() => {
    'key': key,
    if (label != null) 'label': label,
    'mode': mode,
    if (folder != null) 'folder': folder,
    if (song != null) 'song': song,
    if (archive) 'archive': true,
    if (isAccount) 'sessionToken': sessionToken,
    if (isAccount) 'user': user,
    if (isAccount) 'mfaEnabled': mfaEnabled,
    if (isAccount) 'mfaRequired': mfaRequired,
  };
  factory Session.fromJson(Map<String, dynamic> json) {
    if (json['sessionToken'] is String && json['user'] is Map) {
      final token = json['sessionToken'] as String;
      final user = Map<String, dynamic>.from(json['user'] as Map);
      if (token.isEmpty ||
          user['id'] is! String ||
          !['teacher', 'student'].contains(user['role'])) {
        throw const FormatException('Сохранённый вход недействителен.');
      }
      return Session.account(
        token,
        user,
        mfaEnabled: json['mfaEnabled'] == true,
        mfaRequired: json['mfaRequired'] == true,
      );
    }
    final key = json['key'];
    final mode = json['mode'];
    final folder = json['folder'];
    final song = json['song'];
    if (key is! String ||
        !RegExp(r'^[\w-]{8,}$').hasMatch(key) ||
        (mode != 't' && mode != 's') ||
        (folder != null && folder is! String) ||
        (song != null && song is! String) ||
        (mode == 's' && json['archive'] == true)) {
      throw const FormatException('Сохранённая ссылка недействительна.');
    }
    return Session(
      key: key,
      mode: mode as String,
      folder: folder as String?,
      song: song as String?,
      archive: json['archive'] == true,
      label: json['label'] is String ? json['label'] as String : null,
    );
  }
}

class SongFile {
  const SongFile({required this.name, this.size = 0, this.modified = ''});
  final String name;
  final int size;
  final String modified;
  factory SongFile.fromJson(Map<String, dynamic> json) => SongFile(
    name: json['name'] as String,
    size: (json['size'] as num?)?.toInt() ?? 0,
    modified: json['modified'] as String? ?? '',
  );
}

class ParsedFileName {
  const ParsedFileName(this.title, this.kind, this.label);
  final String title;
  final String kind;
  final String label;
}

String songKey(String title) => unorm
    .nfd(title.toLowerCase().replaceAll('ё', 'е'))
    .replaceAll(RegExp(r'[\u0300-\u036f]'), '')
    .replaceAll(RegExp('[’\'`]'), "'")
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();

ParsedFileName parseFileName(String fileName) {
  final base = fileName.replaceFirst(RegExp(r'\.[^.]+$'), '').trim();
  var depth = 0;
  var found = -1;
  for (var i = 0; i < base.length; i++) {
    final c = base[i];
    if (c == '(') {
      depth++;
    } else if (c == ')') {
      if (depth > 0) depth--;
    } else if (depth == 0 && '+-−–'.contains(c)) {
      if (i + 1 == base.length || base[i + 1] == ' ' || base[i + 1] == '(') {
        found = i;
      }
    }
  }
  if (found >= 0) {
    final title = base.substring(0, found).trim();
    var label = base.substring(found + 1).trim();
    if (label.startsWith('(') && label.endsWith(')')) {
      label = label.substring(1, label.length - 1).trim();
    }
    return ParsedFileName(
      title.isEmpty ? base : title,
      base[found] == '+' ? 'plus' : 'minus',
      label,
    );
  }
  final match = RegExp(r'^(.*?)\s*\(([^()]*)\)\s*$').firstMatch(base);
  if (match != null && match[1]!.isNotEmpty) {
    return ParsedFileName(match[1]!.trim(), 'orig', match[2]!.trim());
  }
  return ParsedFileName(base, 'orig', '');
}

class AudioVariant {
  const AudioVariant({
    required this.kind,
    required this.label,
    required this.file,
  });
  final String kind;
  final String label;
  final SongFile file;
  String get displayName {
    final name = {'minus': 'Минус', 'plus': 'Плюс', 'orig': 'Оригинал'}[kind]!;
    return label.isEmpty || (kind == 'orig' && songKey(label) == 'оригинал')
        ? name
        : '$name · $label';
  }
}

class Song {
  const Song({
    required this.key,
    required this.title,
    required this.variants,
    this.lyricsFile,
    this.pdfs = const [],
    this.meta = const {},
    this.modified = '',
  });
  final String key;
  final String title;
  final List<AudioVariant> variants;
  final SongFile? lyricsFile;
  final List<SongFile> pdfs;
  final Map<String, dynamic> meta;
  final String modified;
}

final _audioExt = RegExp(
  r'\.(mp3|wav|m4a|aac|ogg|oga|flac|opus|webm)$',
  caseSensitive: false,
);
final _lyricsExt = RegExp(r'\.txt$', caseSensitive: false);
int _capitals(String text) => text.runes.where((rune) {
  final c = String.fromCharCode(rune);
  return c.toUpperCase() == c && c.toLowerCase() != c;
}).length;

// Dart's core comparator has no locale collation. Keep Russian labels in
// alphabetic order (including ё), with the same kind/empty-label precedence.
String _labelOrder(String value) =>
    value.toLowerCase().replaceAll('ё', 'е\u0001');

/// View sorting never mutates the saved personal order or the source list.
List<Song> sortSongsForView(
  Iterable<Song> songs, {
  required String mode,
  List<String> manualOrder = const [],
}) {
  int alphabet(Song a, Song b) {
    final left = a.title.toLowerCase(), right = b.title.toLowerCase();
    final value = left
        .replaceAll('ё', 'е')
        .compareTo(right.replaceAll('ё', 'е'));
    if (value != 0) return value;
    final original = left.compareTo(right);
    return original != 0 ? original : a.key.compareTo(b.key);
  }

  final positions = {
    for (var i = 0; i < manualOrder.length; i++) manualOrder[i]: i,
  };
  return [...songs]..sort((a, b) {
    if (mode == 'alphabet') return alphabet(a, b);
    if (mode == 'newest') {
      final left = DateTime.tryParse(a.modified)?.millisecondsSinceEpoch ?? 0;
      final right = DateTime.tryParse(b.modified)?.millisecondsSinceEpoch ?? 0;
      final value = right.compareTo(left);
      return value != 0 ? value : alphabet(a, b);
    }
    final value = (positions[a.key] ?? manualOrder.length).compareTo(
      positions[b.key] ?? manualOrder.length,
    );
    return value != 0 ? value : alphabet(a, b);
  });
}

List<Song> groupSongs(
  List<SongFile> files, {
  Map<String, dynamic> meta = const {},
}) {
  final titles = <String, String>{};
  final variants = <String, List<AudioVariant>>{};
  final modified = <String, String>{};
  final lyrics = <String, SongFile>{};
  final pdfs = <String, List<SongFile>>{};
  for (final file in files) {
    if (file.name.toLowerCase().endsWith('.pdf')) {
      final title = parseFileName(file.name).title;
      final key = songKey(title);
      titles.putIfAbsent(key, () => title);
      (pdfs[key] ??= []).add(file);
      modified[key] = file.modified;
    } else if (_lyricsExt.hasMatch(file.name)) {
      lyrics[songKey(file.name.replaceFirst(_lyricsExt, '').trim())] = file;
    } else if (_audioExt.hasMatch(file.name)) {
      final parsed = parseFileName(file.name);
      final key = songKey(parsed.title);
      if (!titles.containsKey(key) ||
          _capitals(parsed.title) > _capitals(titles[key]!)) {
        titles[key] = parsed.title;
      }
      (variants[key] ??= []).add(
        AudioVariant(kind: parsed.kind, label: parsed.label, file: file),
      );
      if (file.modified.compareTo(modified[key] ?? '') > 0) {
        modified[key] = file.modified;
      }
    }
  }
  for (final entry in lyrics.entries) {
    if (!titles.containsKey(entry.key)) {
      titles[entry.key] = entry.value.name.replaceFirst(_lyricsExt, '').trim();
      modified[entry.key] = entry.value.modified;
    }
  }
  const order = {'minus': 0, 'plus': 1, 'orig': 2};
  return titles.entries
      .map((entry) {
        final audio = variants[entry.key] ?? <AudioVariant>[];
        audio.sort((a, b) {
          final kind = order[a.kind]!.compareTo(order[b.kind]!);
          if (kind != 0) return kind;
          if (a.label.isEmpty != b.label.isEmpty) {
            return a.label.isEmpty ? -1 : 1;
          }
          return _labelOrder(a.label).compareTo(_labelOrder(b.label));
        });
        final songMeta = meta[entry.key];
        return Song(
          key: entry.key,
          title: entry.value,
          variants: List.unmodifiable(audio),
          lyricsFile: lyrics[entry.key],
          pdfs: List.unmodifiable(pdfs[entry.key] ?? <SongFile>[]),
          modified: modified[entry.key] ?? '',
          meta: songMeta is Map
              ? Map<String, dynamic>.from(songMeta)
              : const {},
        );
      })
      .toList(growable: false);
}

class Student {
  Student({
    required this.id,
    required this.name,
    this.kind = 'individual',
    this.alias,
    this.aliases = const [],
    this.songOrder = const [],
    this.archivedAt,
    this.files = const [],
    this.meta = const {},
  }) : songs = groupSongs(files, meta: meta);
  final String id;
  final String name;
  final String kind;
  final String? alias;
  final List<String> aliases;
  final List<String> songOrder;
  String get kindLabel => switch (kind) {
    'duet' => 'Дуэт',
    'ensemble' => 'Ансамбль',
    _ => 'Личное',
  };
  final String? archivedAt;
  final List<SongFile> files;
  final Map<String, dynamic> meta;
  final List<Song> songs;
  bool get isArchived => archivedAt != null && archivedAt!.isNotEmpty;
  factory Student.fromJson(Map<String, dynamic> json) => Student(
    id: json['id'] as String,
    name: json['name'] as String,
    kind: json['kind'] as String? ?? 'individual',
    alias: json['alias'] as String?,
    aliases: List<String>.from(json['aliases'] as List? ?? []),
    songOrder: List<String>.from(json['songOrder'] as List? ?? []),
    archivedAt: json['archivedAt'] as String?,
    files: (json['files'] as List? ?? [])
        .map(
          (file) => SongFile.fromJson(Map<String, dynamic>.from(file as Map)),
        )
        .toList(growable: false),
    meta: Map<String, dynamic>.from(json['meta'] as Map? ?? {}),
  );
}

class Library {
  const Library({
    required this.role,
    required this.students,
    this.ownId,
    this.preferences = const {},
    this.account,
    this.ownIds = const [],
  });
  final String role;
  final List<Student> students;
  final String? ownId;
  final Map<String, dynamic> preferences;
  final Map<String, dynamic>? account;
  final List<String> ownIds;
  String? get personalSpaceId => ownId ?? students.firstOrNull?.id;
  factory Library.fromJson(Map<String, dynamic> json) => Library(
    role: json['role'] as String,
    preferences: Map<String, dynamic>.from(json['preferences'] as Map? ?? {}),
    ownId: json['ownId'] as String?,
    account: json['account'] is Map
        ? Map<String, dynamic>.from(json['account'] as Map)
        : null,
    ownIds: List<String>.from(json['ownIds'] as List? ?? []),
    students: (json['students'] as List)
        .map(
          (student) =>
              Student.fromJson(Map<String, dynamic>.from(student as Map)),
        )
        .toList(growable: false),
  );
}

class ApiFailure implements Exception {
  const ApiFailure(
    this.status,
    this.message, {
    this.code,
    this.spaceId,
    this.retryAfter,
  });
  final int? retryAfter;
  final String? code;
  final String? spaceId;
  final int status;
  final String message;
  @override
  String toString() => message;
}

ApiFailure _httpFailure(int status) => ApiFailure(status, switch (status) {
  401 || 403 =>
    'Доступ закрыт или ссылка недействительна. Обратитесь к преподавателю.',
  404 => 'Материал больше не найден. Обновите список песен.',
  400 => 'Проверьте введённые данные и название.',
  409 => 'Материалы уже изменились или такое название существует. Обновите список перед повтором.',
  429 => 'Слишком много запросов. Подождите перед повтором.',
  _ => 'Сервер временно недоступен. Попробуйте ещё раз.',
});

class SongsApi {
  SongsApi({http.Client? client}) : _client = client ?? http.Client();
  final http.Client _client;
  static const _timeout = Duration(seconds: 25);
  static const _transportDiagnostics = bool.fromEnvironment(
    'SONGS_TRANSPORT_DIAGNOSTICS',
    defaultValue: false,
  );
  int _diagnosticSequence = 0;

  ApiFailure responseFailure(http.BaseResponse response) {
    if (response is http.Response && response.statusCode == 403) {
      try {
        final value = jsonDecode(utf8.decode(response.bodyBytes));
        if (value is Map && value['code'] == 'MFA_INVALID') {
          return const ApiFailure(
            403,
            'Код не подошёл или уже использован. Введите новый код.',
            code: 'MFA_INVALID',
          );
        }
        if (value is Map && value['code'] == 'MFA_REQUIRED') {
          return const ApiFailure(
            403,
            'Подтвердите вход кодом двухэтапной защиты.',
            code: 'MFA_REQUIRED',
          );
        }
      } catch (_) {}
    }
    if (response.statusCode == 429) {
      final seconds = int.tryParse(response.headers['retry-after'] ?? '');
      return ApiFailure(
        429,
        seconds == null
            ? 'Слишком много запросов. Подождите перед повтором.'
            : 'Слишком много запросов. Повторите через $seconds с.',
        retryAfter: seconds,
      );
    }
    return _httpFailure(response.statusCode);
  }

  Future<Map<String, dynamic>> auth(
    String path, {
    Map<String, dynamic>? body,
    Session? session,
  }) async {
    if (!RegExp(r'^/auth/[a-zA-Z0-9/_-]+$').hasMatch(path)) {
      throw const ApiFailure(400, 'Недопустимый запрос входа.');
    }
    final request = http.Request(
      body == null ? 'GET' : 'POST',
      Uri.parse('$serverOrigin$path'),
    )..headers['Content-Type'] = 'application/json';
    if (session?.sessionToken != null) {
      request.headers['Authorization'] = 'Bearer ${session!.sessionToken}';
    }
    if (body != null) request.body = jsonEncode(body);
    final response = await _send(request, operation: 'auth');
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw responseFailure(response);
    }
    try {
      return Map<String, dynamic>.from(
        jsonDecode(utf8.decode(response.bodyBytes)) as Map,
      );
    } catch (_) {
      throw const ApiFailure(502, 'Не удалось прочитать ответ сервера.');
    }
  }

  Future<http.Response> _send(
    http.Request request, {
    Duration timeout = _timeout,
    String operation = 'material',
  }) async {
    request.followRedirects = false;
    final sequence = ++_diagnosticSequence;
    final elapsed = Stopwatch()..start();
    void trace(String stage) {
      if (!_transportDiagnostics) return;
      // Never log a URI, query, headers, body, filename or exception message.
      // Only fixed transport stages, owned host and response measurements.
      debugPrint(
        '[Songs transport] id=$sequence operation=$operation '
        'method=${request.method} host=${request.url.host} '
        'stage=$stage elapsedMs=${elapsed.elapsedMilliseconds}',
      );
    }

    trace('start');
    try {
      return await (() async {
        final response = await _client.send(request);
        trace('headers status=${response.statusCode}');
        final complete = await http.Response.fromStream(response);
        trace(
          'complete status=${complete.statusCode} bytes=${complete.bodyBytes.length}',
        );
        return complete;
      })().timeout(timeout);
    } on TimeoutException {
      trace('timeout');
      throw const ApiFailure(
        0,
        'Сервер не ответил вовремя. Проверьте подключение.',
      );
    } catch (failure) {
      trace('failure type=${failure.runtimeType}');
      throw const ApiFailure(0, 'Не удалось подключиться. Проверьте интернет.');
    }
  }

  Future<Map<String, dynamic>> _call(
    Session session,
    String action, [
    Map<String, dynamic> params = const {},
  ]) async {
    final request = http.Request('POST', Uri.parse('$serverOrigin/api'))
      ..headers['Content-Type'] = 'text/plain; charset=utf-8'
      ..body = jsonEncode({
        'action': action,
        if (!session.isAccount) 'key': session.key,
        ...params,
      });
    if (session.isAccount) {
      request.headers['Authorization'] = 'Bearer ${session.sessionToken}';
    }
    final response = await _send(
      request,
      operation: RegExp(r'^[A-Za-z][A-Za-z0-9]*$').hasMatch(action)
          ? 'api:$action'
          : 'api:other',
      timeout: action == 'renderAudio' || action == 'waveform'
          ? const Duration(seconds: 180)
          : _timeout,
    );
    if (response.statusCode != 200) {
      if (response.statusCode == 403) {
        try {
          final failure = jsonDecode(utf8.decode(response.bodyBytes));
          if (failure is Map && failure['code'] == 'PERSONAL_ACCESS_REQUIRED') {
            throw ApiFailure(
              403,
              'Откройте свою личную ссылку, чтобы войти в группу.',
              code: 'PERSONAL_ACCESS_REQUIRED',
              spaceId: failure['spaceId'] is String
                  ? failure['spaceId'] as String
                  : null,
            );
          }
        } on ApiFailure {
          rethrow;
        } catch (_) {
          /* Generic safe error below. */
        }
      }
      throw responseFailure(response);
    }
    try {
      final json = jsonDecode(utf8.decode(response.bodyBytes));
      if (json is! Map<String, dynamic> || json.containsKey('error')) {
        throw const FormatException();
      }
      if (json['href'] is String &&
          const {'url', 'uploadUrl', 'renderAudio'}.contains(action)) {
        final uri = canonicalMaterialUri(
          Uri.tryParse(json['href'] as String),
          action == 'url'
              ? {'/media'}
              : action == 'uploadUrl'
              ? {'/upload'}
              : {'/media', '/rendered'},
        );
        if (uri == null) throw const FormatException();
        json['href'] = uri.toString();
      }
      return json;
    } catch (_) {
      throw const ApiFailure(
        502,
        'Сервер вернул непонятный ответ. Попробуйте ещё раз.',
      );
    }
  }

  Future<Library> library(Session session) async {
    final json = await _call(session, 'library', {'includeSpaces': true});
    try {
      final library = Library.fromJson(json);
      if (library.role != (session.isTeacher ? 'teacher' : 'student')) {
        throw const FormatException();
      }
      if (session.isAccount &&
          (library.students.map((s) => s.id).toSet().length !=
                  library.students.length ||
              library.students.any(
                (s) => !['individual', 'duet', 'ensemble'].contains(s.kind),
              ))) {
        throw const FormatException();
      }
      if (!session.isTeacher && !session.isAccount) {
        final ownId = library.personalSpaceId;
        if (library.students.isEmpty ||
            (library.students.length > 1 && library.ownId == null) ||
            !library.students.any((space) => space.id == ownId) ||
            library.students.map((space) => space.id).toSet().length !=
                library.students.length ||
            library.students.any(
              (space) =>
                  !['individual', 'duet', 'ensemble'].contains(space.kind) ||
                  (space.kind == 'individual' && space.id != ownId),
            )) {
          throw const FormatException();
        }
      }
      return library;
    } catch (_) {
      throw const ApiFailure(
        502,
        'Не удалось прочитать библиотеку. Обновите страницу.',
      );
    }
  }

  Future<void> setSongOrder(
    Session session,
    String folder,
    List<String> order,
  ) async {
    await _call(session, 'setSongOrder', {'folder': folder, 'order': order});
  }

  Future<void> setReadingFont(Session session, String font) async {
    await _call(session, 'setPreferences', {'readingFont': font});
  }

  Future<Map<String, dynamic>> spaceLink(Session session, String folder) =>
      _call(session, 'spaceLink', {'folder': folder});
  Future<Map<String, dynamic>> accountAction(
    Session session,
    String action, [
    Map<String, dynamic> params = const {},
  ]) => _call(session, action, params);
  Future<void> saveTonality(
    Session session,
    String folder,
    String song,
    String name,
    Map<String, dynamic> key,
  ) async {
    await _call(session, 'saveMeta', {
      'folder': folder,
      'song': song,
      'patch': {
        'tonality': {name: key},
      },
    });
  }

  Future<Map<String, dynamic>> waveform(
    Session session,
    String folder,
    String name,
  ) => _call(session, 'waveform', {'folder': folder, 'name': name});
  Future<Map<String, dynamic>> renderAudio(
    Session session,
    String folder,
    String name,
    int semitones,
    double speed, {
    bool publish = false,
  }) => _call(session, 'renderAudio', {
    'folder': folder,
    'name': name,
    'semitones': semitones,
    'speed': speed,
    'publish': publish,
  });
  Future<Uint8List> downloadRendered(Uri uri) async {
    final canonical = canonicalMaterialUri(uri, {'/media', '/rendered'});
    if (canonical == null) {
      throw const ApiFailure(400, 'Неподдерживаемый адрес записи.');
    }
    final response = await _send(http.Request('GET', canonical));
    if (response.statusCode != 200) throw responseFailure(response);
    return response.bodyBytes;
  }

  Future<void> createStudent(Session session, String name) async {
    if (!session.isTeacher) {
      throw const ApiFailure(
        403,
        'Добавлять учеников может только преподаватель.',
      );
    }
    final trimmed = name.trim();
    if (trimmed.isEmpty ||
        trimmed.length > 200 ||
        RegExp(r'[\\/\x00-\x1f]').hasMatch(trimmed)) {
      throw const ApiFailure(
        400,
        'Введите имя без слешей и переносов строк (до 200 знаков).',
      );
    }
    await _call(session, 'createStudent', {'name': trimmed});
  }

  Future<void> saveLyrics(
    Session session,
    String folder,
    String name,
    String text,
    String? modified,
  ) async {
    await _call(session, 'saveLyrics', {
      'folder': folder,
      'name': name,
      'text': text,
      'expectedModified': modified,
    });
  }

  Future<void> editSong(
    Session session,
    String folder,
    String song,
    Map<String, dynamic> edits,
  ) async {
    await _call(session, 'editSong', {
      'folder': folder,
      'song': song,
      ...edits,
    });
  }

  Future<void> saveTimings(
    Session session,
    String folder,
    String song,
    Map<String, dynamic>? timings, {
    Object? expectedTimings,
    String? track,
    Object? expectedTrackTimings,
  }) async {
    await _call(session, 'saveTimings', {
      'folder': folder,
      'song': song,
      'timings': timings,
      'expectedTimings': expectedTimings,
      'track': ?track,
      if (track != null) 'expectedTrackTimings': expectedTrackTimings,
    });
  }

  Future<void> saveImpulse(
    Session session,
    String folder,
    String song,
    String value,
  ) async {
    final impulse = value.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (impulse.isEmpty ||
        impulse.length > 40 ||
        impulse.split(' ').length > 2) {
      throw const ApiFailure(
        400,
        'Импульс — одно существительное или максимум два слова.',
      );
    }
    await _call(session, 'saveMeta', {
      'folder': folder,
      'song': song,
      'patch': {'impulse': impulse},
    });
  }

  Future<void> saveTempo(
    Session session,
    String folder,
    String song,
    String name,
    Map<String, dynamic> tempo,
  ) async {
    if (!session.isTeacher) {
      throw const ApiFailure(
        403,
        'Темп для пространства сохраняет преподаватель.',
      );
    }
    await _call(session, 'saveMeta', {
      'folder': folder,
      'song': song,
      'patch': {
        'tempo': {
          name: {
            ...tempo,
            if (tempo['beats'] is List)
              'beats': encodeBeatGrid(decodeBeatGrid(tempo['beats'])),
          },
        },
      },
    });
  }

  Future<void> teacherAction(
    Session session,
    String action,
    Map<String, dynamic> params,
  ) async {
    if (!session.isTeacher) {
      throw const ApiFailure(403, 'Это действие доступно преподавателю.');
    }
    await _call(session, action, params);
  }

  Future<Uint8List> download(
    Session session,
    String folder,
    SongFile file,
  ) async {
    final uri = await mediaUrl(session, folder, file.name);
    final request = http.Request('GET', uri)..followRedirects = false;
    final response = await _client
        .send(request)
        .timeout(const Duration(seconds: 30));
    if (response.statusCode != 200) throw responseFailure(response);
    if ((response.contentLength ?? 0) > 268435456) {
      throw const ApiFailure(413, 'Файл слишком большой для скачивания.');
    }
    final bytes = BytesBuilder(copy: false);
    await for (final chunk in response.stream.timeout(
      const Duration(seconds: 60),
    )) {
      if (bytes.length + chunk.length > 268435456) {
        throw const ApiFailure(413, 'Файл слишком большой для скачивания.');
      }
      bytes.add(chunk);
    }
    final result = bytes.takeBytes();
    if (file.size > 0 && result.length != file.size) {
      throw const ApiFailure(
        409,
        'Запись изменилась. Обновите материалы и скачайте заново.',
      );
    }
    return result;
  }

  Future<void> upload(
    Session session,
    String folder,
    String name,
    Uint8List bytes, {
    bool overwrite = false,
    bool Function()? canContinue,
  }) async {
    if (canContinue?.call() == false) {
      throw const ApiFailure(403, 'Вход изменился.');
    }
    if (!session.isTeacher) {
      throw const ApiFailure(403, 'Аудиофайлы меняет преподаватель.');
    }
    validateUploadSize(bytes.length);
    final ticket = await _call(session, 'uploadUrl', {
      'folder': folder,
      'name': name,
      'overwrite': overwrite,
    });
    if (canContinue?.call() == false) {
      throw const ApiFailure(403, 'Вход изменился.');
    }
    final uri = Uri.tryParse(ticket['href'] as String? ?? '');
    if (!trustedMaterialUri(uri, {'/upload'})) {
      throw const ApiFailure(
        502,
        'Не удалось получить безопасный адрес загрузки.',
      );
    }
    final request = http.Request('PUT', uri!)
      ..followRedirects = false
      ..bodyBytes = bytes;
    final response = await _client
        .send(request)
        .timeout(const Duration(minutes: 3));
    await response.stream.drain<void>();
    if (response.statusCode != 200) throw responseFailure(response);
  }

  Future<Uri> mediaUrl(Session session, String folder, String name) async {
    final json = await _call(session, 'url', {'folder': folder, 'name': name});
    final uri = json['href'] is String
        ? Uri.tryParse(json['href'] as String)
        : null;
    if (!trustedMaterialUri(uri, {'/media'})) {
      throw const ApiFailure(
        502,
        'Не удалось получить безопасную ссылку на материал.',
      );
    }
    return uri!;
  }

  Future<String> lyrics(Session session, String folder, SongFile file) async {
    final uri = await mediaUrl(session, folder, file.name);
    final response = await _send(http.Request('GET', uri));
    if (response.statusCode != 200) throw responseFailure(response);
    if (response.bodyBytes.length > 1048576) {
      throw const ApiFailure(413, 'Текст слишком большой для просмотра.');
    }
    try {
      return utf8.decode(response.bodyBytes).replaceFirst('\ufeff', '');
    } catch (_) {
      throw const ApiFailure(502, 'Не удалось прочитать текст.');
    }
  }

  void close() => _client.close();
}
