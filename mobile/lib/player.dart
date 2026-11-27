import 'dart:async';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:just_audio_background/just_audio_background.dart';

import 'data.dart';
import 'brand.dart';
import 'timed_lyrics.dart';
import 'lyrics.dart';

const _audioDiagnostics = bool.fromEnvironment('SONGS_AUDIO_DIAGNOSTICS');
void _audioTrace(String stage) {
  if (_audioDiagnostics) debugPrint('SONGS_AUDIO $stage');
}

enum PlayerPresentation { hidden, working, expanded }

class LyricsModeIcon extends StatelessWidget {
  const LyricsModeIcon({super.key});
  @override
  Widget build(BuildContext context) => CustomPaint(
    size: const Size(22, 22),
    painter: _LyricsModePainter(Theme.of(context).colorScheme.onSurfaceVariant),
  );
}

class _LyricsModePainter extends CustomPainter {
  const _LyricsModePainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.6
      ..strokeCap = StrokeCap.round;
    for (final points in <List<double>>[
      [2, 4, 11, 4],
      [6.5, 4, 6.5, 15],
      [14, 5, 21, 5],
      [14, 10, 21, 10],
      [14, 15, 21, 15],
      [2, 20, 21, 20],
    ]) {
      canvas.drawLine(
        Offset(points[0], points[1]),
        Offset(points[2], points[3]),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_LyricsModePainter old) => old.color != color;
}

/// A seek never escapes the known duration, including a backwards skip at zero.
Duration boundedSeek(Duration requested, Duration total) {
  if (total <= Duration.zero) return Duration.zero;
  return Duration(
    microseconds: requested.inMicroseconds.clamp(0, total.inMicroseconds),
  );
}

String playbackTime(Duration value) {
  final seconds = value.inSeconds.clamp(0, 359999);
  final minutes = seconds ~/ 60;
  return '$minutes:${(seconds % 60).toString().padLeft(2, '0')}';
}

/// Coalesces a drag/rapid seeks: at most one native request and the latest
/// pending target survive. Superseded requests never report an old failure.
class LatestSeekQueue {
  LatestSeekQueue(this.apply);
  final Future<void> Function(Duration) apply;
  ({Duration target, Completer<bool> done})? _pending;
  bool _running = false;
  Future<bool> request(Duration target) {
    _pending?.done.complete(false);
    final done = Completer<bool>();
    _pending = (target: target, done: done);
    if (!_running) {
      _running = true;
      scheduleMicrotask(_drain);
    }
    return done.future;
  }

  Future<void> _drain() async {
    while (_pending != null) {
      final next = _pending!;
      _pending = null;
      try {
        await apply(next.target);
        next.done.complete(_pending == null);
      } catch (error, trace) {
        if (_pending == null) {
          next.done.completeError(error, trace);
        } else {
          next.done.complete(false);
        }
      }
    }
    _running = false;
  }
}

/// Pausing bypasses seek serialization. Reconcile the latest intent after the
/// native acknowledgement, even when the original caller has timed out.
Future<void> pauseRespectingLatestIntent({
  required Future<void> Function() pauseNative,
  required bool Function() resumeStillWanted,
  required VoidCallback resumeCurrent,
}) async {
  await pauseNative();
  if (resumeStillWanted()) resumeCurrent();
}

/// Exactly one player owns the foreground and lock-screen playback session.
/// Creating the controller does not touch native plugins or load any material.
class PlayerController extends ChangeNotifier {
  PlayerController({this.onAccessDenied});

  final VoidCallback? onAccessDenied;
  AudioPlayer? _native;
  final List<StreamSubscription<dynamic>> _subscriptions = [];
  Future<void> _operations = Future<void>.value();
  int _generation = 0;
  int _seekRequest = 0, _seekQueueGeneration = -1;
  LatestSeekQueue? _seekQueue;
  Duration? _seekPreview;
  Future<void>? _nativeRetirement;
  bool _nativeNeedsRestart = false;
  bool _nativeFailed = false;
  bool _disposed = false;
  bool _ready = false;
  bool _loading = false;
  bool _playing = false;
  bool _buffering = false;
  bool _autoplayAllowed = false;
  bool _pausePending = false;
  int _pauseRevision = 0;
  Duration _position = Duration.zero;
  Duration _duration = Duration.zero;
  String? _title;
  String? _variant;
  String? _folderId;
  String? _fileName;
  String? _error;
  double _speed = 1;
  bool _repeat = false;
  Future<void> Function()? _retry;
  PlayerPresentation presentation = PlayerPresentation.working;
  String? playingSongKey;
  Song? playingSong;
  String? lyrics;
  List<double> peaks = const [];
  String? sourceFileName;
  String? compatibleTimingSource;
  double? _analysisDuration;
  int _timingLookupGeneration = -1;
  int semitones = 0;
  int seekRevision = 0;
  Future<void> previewRendered(Uri uri) async {
    if (!hasTrack) return;
    _autoplayAllowed = true;
    final generation = ++_generation;
    final old = position;
    _seekPreview = null;
    _nativeFailed = false;
    _loading = true;
    _changed();
    try {
      await _serialize(() async {
        if (!_current(generation)) return;
        final p = _player();
        await p.stop().timeout(const Duration(seconds: 8));
        if (!_current(generation)) return;
        final d = await p
            .setAudioSource(
              AudioSource.uri(
                uri,
                tag: MediaItem(
                  id: 'practice-version',
                  title: _title!,
                  artist: 'Высота ${semitones >= 0 ? '+' : ''}$semitones',
                  album: 'Сад звука',
                ),
              ),
            )
            .timeout(const Duration(seconds: 30));
        if (!_current(generation)) return;
        _duration = d ?? Duration.zero;
        _ready = true;
        await p.setSpeed(_speed).timeout(const Duration(seconds: 5));
        await p
            .seek(boundedSeek(old, _duration))
            .timeout(const Duration(seconds: 12));
        _position = boundedSeek(old, _duration);
        _loading = false;
        _changed();
        _startPlayback(p, generation);
      });
    } catch (e) {
      _failed(e, generation);
    }
  }

  void updateSongMetadata(Song song) {
    if (playingSongKey != song.key) return;
    playingSong = song;
    _changed();
  }

  void expand() {
    presentation = PlayerPresentation.expanded;
    _changed();
  }

  void reveal() {
    presentation = PlayerPresentation.working;
    _changed();
  }

  Future<void> collapse() async {
    if (presentation == PlayerPresentation.expanded) {
      reveal();
      return;
    }
    await hideToHandle();
  }

  Future<void> hideToHandle() async {
    _autoplayAllowed = false;
    presentation = PlayerPresentation.hidden;
    _changed();
    await pausePlayback();
  }

  bool get hasTrack => _title != null;
  String? get songTitle => _title;
  String? get variantName => _variant;
  String? get playingFolderId => _folderId;
  String? get playingFileName => _fileName;
  String? get error => _error;
  bool get isLoading => _loading;
  bool get isPlaying => _playing;
  bool get isSounding => isPlaying && !_buffering && !isLoading;
  bool get canSeek =>
      _ready && !_nativeFailed && _duration > Duration.zero && !_loading;
  Duration get position => boundedSeek(_seekPreview ?? _position, _duration);
  Duration get duration => _duration;
  double get speed => _speed;
  bool get repeat => _repeat;

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  AudioPlayer _player() {
    if (_native != null) return _native!;
    final player = AudioPlayer();
    _native = player;
    _subscriptions.addAll([
      player.positionDiscontinuityStream.listen((event) {
        // Includes lock-screen seeks and automatic repeat wrapping, which do
        // not pass through this widget's seek buttons.
        if (_ready && _seekPreview == null) {
          seekRevision++;
          _position = event.event.updatePosition;
          _changed();
        }
      }),
      player.positionStream.listen((value) {
        if (_ready && _seekPreview == null) _position = value;
        _changed();
      }),
      player.durationStream.listen((value) {
        if (_ready) _duration = value ?? Duration.zero;
        _changed();
      }),
      player.playerStateStream.listen((state) {
        _buffering =
            state.processingState == ProcessingState.buffering ||
            state.processingState == ProcessingState.loading;
        _playing =
            _ready &&
            !_nativeFailed &&
            !(_pausePending && !_autoplayAllowed) &&
            state.playing &&
            state.processingState != ProcessingState.completed;
        _changed();
      }),
      player.errorStream.listen((failure) {
        _audioTrace('native failure code=${failure.code}');
        if (_ready && !_disposed) {
          _nativeFailed = true;
          _error = 'Не удалось продолжить запись. Нажмите «Повторить».';
          _playing = false;
          _changed();
        }
      }),
    ]);
    return player;
  }

  bool _current(int generation) => !_disposed && generation == _generation;

  // Native mutations are serialized: an old source cannot finish after a new
  // source and replace it. Generation checks also discard old HTTP responses.
  Future<void> _serialize(Future<void> Function() action) {
    final next = _operations.then((_) => action());
    _operations = next.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return next;
  }

  Future<void> _retireUnresponsiveNative(int generation) async {
    if (!_current(generation)) return;
    _audioTrace('native recovery requested');
    final retired = _native;
    _native = null;
    ++_generation;
    _operations = Future<void>.value();
    _position = position;
    _seekPreview = null;
    _nativeFailed = true;
    _ready = _loading = _playing = false;
    _error =
        'Проигрыватель не ответил. Нажмите «Повторить» для восстановления.';
    for (final subscription in _subscriptions) {
      unawaited(subscription.cancel());
    }
    _subscriptions.clear();
    _changed();
    // A timeout does not cancel native work. Detach the old instance and never
    // create another until its disposal finishes; background supports one only.
    _nativeRetirement = (() async {
      try {
        await retired?.dispose().timeout(const Duration(seconds: 4));
        _audioTrace('native recovery disposed');
      } catch (_) {
        _nativeNeedsRestart = true;
        if (!_disposed) {
          _error = 'Проигрыватель не ответил. Полностью закройте и снова откройте приложение.';
          _changed();
        }
        _audioTrace('native recovery requires restart');
      }
    })();
    await _nativeRetirement;
  }

  void _failed(Object failure, int generation) {
    _audioTrace(
      'failure type=${failure.runtimeType}${failure is PlayerException ? ' code=${failure.code}' : ''}',
    );
    if (!_current(generation)) return;
    if (failure is TimeoutException) {
      unawaited(_retireUnresponsiveNative(generation));
      return;
    }
    _loading = false;
    _playing = false;
    _nativeFailed = true;
    if (failure is ApiFailure) {
      _error = failure.message;
      if (failure.status == 403) {
        unawaited(stop());
        onAccessDenied?.call();
        return;
      }
    } else if (failure is TimeoutException) {
      _error =
          'Запись не ответила вовремя. Проверьте интернет и повторите переход.';
    } else {
      // Native error messages can contain a signed URL; never expose them.
      _error = 'Не удалось открыть запись. Нажмите «Повторить».';
    }
    _changed();
  }

  void _resolveCompatibleTimings(
    SongsApi api,
    Session session,
    String folder,
    Song song,
    AudioVariant variant,
    int generation,
  ) {
    if (variant.kind != 'plus' ||
        lyrics == null ||
        _analysisDuration == null ||
        _timingLookupGeneration == generation ||
        !_current(generation)) {
      return;
    }
    _timingLookupGeneration = generation;
    final binding = validTimings(song, lyrics!);
    if (binding == null) return;
    final sourceName = binding['track'] as String;
    final targetDuration = _analysisDuration;
    unawaited(
      api
          .waveform(session, folder, sourceName)
          .then((data) {
            if (!_current(generation)) return;
            if (timingDurationsMatch(
              targetDuration,
              (data['duration'] as num?)?.toDouble(),
            )) {
              compatibleTimingSource = sourceName;
              _changed();
            }
          })
          .catchError((_) {}),
    );
  }

  Future<void> playVariant(
    SongsApi api,
    Session session,
    String folder,
    Song song,
    AudioVariant variant, {
    Duration startAt = Duration.zero,
    bool autoplay = true,
    bool preservePresentation = false,
  }) async {
    if (_disposed) return;
    final oldDuration = _duration;
    final oldPresentation = presentation;
    final generation = ++_generation;
    _seekPreview = null;
    _nativeFailed = false;
    _autoplayAllowed = autoplay;
    seekRevision++;
    _title = song.title;
    playingSongKey = song.key;
    playingSong = song;
    lyrics = null;
    presentation = preservePresentation
        ? oldPresentation
        : PlayerPresentation.working;
    if (song.lyricsFile != null) {
      unawaited(
        api
            .lyrics(session, folder, song.lyricsFile!)
            .then((value) {
              if (_current(generation)) {
                lyrics = value;
                _resolveCompatibleTimings(
                  api,
                  session,
                  folder,
                  song,
                  variant,
                  generation,
                );
                _changed();
              }
            })
            .catchError((_) {}),
      );
    }
    _variant = variant.displayName;
    _folderId = folder;
    _fileName = variant.file.name;
    sourceFileName = variant.file.name;
    compatibleTimingSource = null;
    _analysisDuration = null;
    semitones = 0;
    peaks = const [];
    _position = preservePresentation ? startAt : Duration.zero;
    _duration = preservePresentation ? oldDuration : Duration.zero;
    _ready = false;
    _loading = true;
    _playing = false;
    _error = null;
    _retry = () => playVariant(
      api,
      session,
      folder,
      song,
      variant,
      startAt: position,
      autoplay: _autoplayAllowed && presentation != PlayerPresentation.hidden,
      preservePresentation: true,
    );
    _changed();
    try {
      _audioTrace('load requested');
      // Stop the old audio before requesting the new signed ticket.
      await _nativeRetirement;
      if (!_current(generation)) return;
      if (_nativeNeedsRestart) {
        throw const ApiFailure(
          422,
          'Полностью закройте и снова откройте приложение для восстановления проигрывателя.',
        );
      }
      _audioTrace('old source stop requested');
      await _serialize(() async {
        if (_current(generation)) {
          await _native?.stop().timeout(const Duration(seconds: 8));
        }
      }).timeout(const Duration(seconds: 8));
      _audioTrace('old source stopped');
      if (!_current(generation)) return;
      _audioTrace('media-ticket requested');
      final uri = await api.mediaUrl(session, folder, variant.file.name);
      _audioTrace('media-ticket received');
      if (!_current(generation)) return;
      unawaited(
        api
            .waveform(session, folder, variant.file.name)
            .then((data) {
              if (_current(generation)) {
                _analysisDuration = (data['duration'] as num?)?.toDouble();
                _resolveCompatibleTimings(
                  api,
                  session,
                  folder,
                  song,
                  variant,
                  generation,
                );
                peaks = (data['peaks'] as List)
                    .map((v) => (v as num).toDouble().clamp(0.0, 1.0))
                    .toList();
                _changed();
              }
            })
            .catchError((_) {}),
      );
      final artwork = await gardenArtworkUri().timeout(
        const Duration(seconds: 3),
        onTimeout: () => null,
      );
      _audioTrace('artwork ready');
      if (!_current(generation)) return;
      await _serialize(() async {
        if (!_current(generation)) return;
        _audioTrace('native player requested');
        final player = _player();
        _audioTrace('source requested');
        final total = await player
            .setAudioSource(
              AudioSource.uri(
                uri,
                tag: MediaItem(
                  // Public metadata never includes the personal key or signed URL.
                  id: Uri(pathSegments: [folder, variant.file.name]).toString(),
                  title: song.title,
                  artist: variant.displayName,
                  album: 'Сад звука',
                  artUri: artwork,
                ),
              ),
            )
            .timeout(
              const Duration(seconds: 30),
              onTimeout: () => throw TimeoutException('Загрузка записи'),
            );
        if (!_current(generation)) return;
        await player.setSpeed(_speed).timeout(const Duration(seconds: 5));
        await player
            .setLoopMode(_repeat ? LoopMode.one : LoopMode.off)
            .timeout(const Duration(seconds: 5));
        if (!_current(generation)) return;
        _audioTrace('source prepared');
        _duration = total ?? player.duration ?? Duration.zero;
        if (startAt > Duration.zero) {
          if (_duration <= Duration.zero) {
            _duration = await player.durationStream
                .firstWhere((value) => value != null && value > Duration.zero)
                .then((value) => value!)
                .timeout(
                  const Duration(seconds: 10),
                  onTimeout: () => throw const ApiFailure(
                    422,
                    'Не удалось определить длительность записи для перехода. Повторите загрузку.',
                  ),
                );
          }
          if (!_current(generation)) return;
          if (startAt >= _duration) {
            throw const ApiFailure(
              422,
              'Таймкод выходит за длительность записи.',
            );
          }
          final target = boundedSeek(startAt, _duration);
          await player.seek(target).timeout(const Duration(seconds: 10));
          if (!_current(generation)) return;
          seekRevision++;
          _position = target;
        }
        _ready = true;
        _loading = false;
        _changed();
        _startPlayback(player, generation);
      });
    } catch (failure) {
      _failed(failure, generation);
    }
  }

  void _startPlayback(AudioPlayer player, int generation) {
    if (!_current(generation) ||
        !_autoplayAllowed ||
        presentation == PlayerPresentation.hidden) {
      return;
    }
    _audioTrace('play requested');
    // play() completes only when paused/stopped; it must not block the queue.
    unawaited(
      player.play().catchError((Object failure) {
        _failed(failure, generation);
      }),
    );
  }

  Future<void> pausePlayback() async {
    _autoplayAllowed = false;
    _playing = false;
    final revision = ++_pauseRevision;
    _pausePending = true;
    _changed();
    final generation = _generation;
    final player = _native;
    try {
      if (player != null) {
        _audioTrace('pause requested');
        await pauseRespectingLatestIntent(
          pauseNative: player.pause,
          resumeStillWanted: () =>
              !_disposed &&
              identical(_native, player) &&
              _ready &&
              !_nativeFailed &&
              hasTrack &&
              _autoplayAllowed &&
              presentation != PlayerPresentation.hidden,
          resumeCurrent: () => _startPlayback(player, _generation),
        ).timeout(const Duration(seconds: 5));
        _audioTrace('pause applied');
      }
    } catch (failure) {
      _failed(failure, generation);
    } finally {
      if (_pauseRevision == revision) _pausePending = false;
    }
  }

  Future<void> togglePlayback() async {
    if (!_ready || _loading || _disposed) return;
    if (_playing ||
        (_native!.playing &&
            !_pausePending &&
            _native!.processingState != ProcessingState.completed)) {
      await pausePlayback();
      return;
    }
    _autoplayAllowed = true;
    final generation = _generation;
    try {
      await _serialize(() async {
        if (!_current(generation)) return;
        final player = _native!;
        if (player.processingState == ProcessingState.completed) {
          await player.seek(Duration.zero).timeout(const Duration(seconds: 12));
        }
        if (_current(generation)) _startPlayback(player, generation);
      });
    } catch (failure) {
      _failed(failure, generation);
    }
  }

  Future<bool> _seekLatest(Duration requested) async {
    if (!canSeek || _disposed) return false;
    final generation = _generation;
    final revision = ++_seekRequest;
    final target = boundedSeek(requested, _duration);
    _seekPreview = target;
    _changed();
    if (_seekQueueGeneration != generation) {
      _seekQueueGeneration = generation;
      _seekQueue = LatestSeekQueue(
        (target) => _serialize(() async {
          if (!_current(generation)) return;
          _audioTrace('seek requested');
          try {
            await _native!.seek(target).timeout(const Duration(seconds: 12));
          } on TimeoutException {
            await _retireUnresponsiveNative(generation);
            rethrow;
          }
          _audioTrace('seek applied');
        }),
      );
    }
    try {
      final applied = await _seekQueue!.request(target);
      if (!_current(generation) || revision != _seekRequest || !applied) {
        return false;
      }
      seekRevision++;
      _position = target;
      _seekPreview = null;
      _error = null;
      _changed();
      return true;
    } catch (failure) {
      if (failure is TimeoutException) {
        await _retireUnresponsiveNative(generation);
        return false;
      }
      if (_current(generation) && revision == _seekRequest) {
        _seekPreview = null;
        _error = 'Не удалось перейти к выбранному месту. Повторите перемотку или загрузите запись заново.';
        _changed();
      }
      return false;
    }
  }

  Future<void> seekTo(Duration requested) async {
    await _seekLatest(requested);
  }

  /// A timestamp click resumes even a paused track, after the latest seek.
  Future<void> seekAndPlay(Duration requested) async {
    if (_disposed) return;
    if (!canSeek) {
      _error = _loading ? 'Дождитесь загрузки записи и нажмите время ещё раз.' : 'Не удалось определить длительность записи. Выберите запись заново.';
      _changed();
      return;
    }
    if (requested >= _duration) {
      _error = 'Таймкод выходит за длительность записи.';
      _changed();
      return;
    }
    _autoplayAllowed = true;
    final generation = _generation;
    if (await _seekLatest(requested)) {
      await _serialize(() async {
        if (_current(generation)) _startPlayback(_native!, generation);
      });
    }
  }

  Future<void> skip(int seconds) =>
      seekTo(position + Duration(seconds: seconds));

  Future<void> setSpeed(double value) async {
    if (!value.isFinite || value < 0.5 || value > 1.5 || _disposed) return;
    _speed = (value * 100).round() / 100;
    _changed();
    final generation = _generation;
    try {
      await _serialize(() async {
        if (_current(generation)) {
          await _native?.setSpeed(_speed).timeout(const Duration(seconds: 5));
        }
      });
    } catch (failure) {
      _failed(failure, generation);
    }
  }

  Future<void> toggleRepeat() async {
    if (_disposed) return;
    _repeat = !_repeat;
    _changed();
    final generation = _generation;
    final mode = _repeat ? LoopMode.one : LoopMode.off;
    try {
      await _serialize(() async {
        if (_current(generation)) {
          await _native?.setLoopMode(mode).timeout(const Duration(seconds: 5));
        }
      });
    } catch (failure) {
      _failed(failure, generation);
    }
  }

  Future<void> retry() async {
    if (!_disposed) await _retry?.call();
  }

  Future<void> stop() async {
    ++_generation;
    _seekPreview = null;
    _autoplayAllowed = false;
    _retry =
        null; // Drop references to the session on logout/access revocation.
    _title = null;
    playingSong = null;
    playingSongKey = null;
    lyrics = null;
    peaks = const [];
    sourceFileName = null;
    compatibleTimingSource = null;
    _analysisDuration = null;
    _variant = null;
    _folderId = null;
    _fileName = null;
    _ready = false;
    _loading = false;
    _playing = false;
    _position = Duration.zero;
    _duration = Duration.zero;
    _error = null;
    _changed();
    try {
      await _serialize(() async {
        await _native?.stop().timeout(const Duration(seconds: 8));
      });
    } catch (_) {
      // Logout must finish even if the audio platform has already shut down.
    }
  }

  @override
  void dispose() {
    _disposed = true;
    ++_generation;
    _retry = null;
    for (final subscription in _subscriptions) {
      unawaited(subscription.cancel());
    }
    final player = _native;
    if (player != null) unawaited(player.dispose());
    super.dispose();
  }
}

/// The sheet follows the finger for its entire travel. Only its handle owns
/// vertical gestures, so scrolling lyrics and horizontal seeks stay independent.
class SongsPlayerSheet extends StatefulWidget {
  const SongsPlayerSheet({
    super.key,
    required this.controller,
    required this.maximumHeight,
    required this.workingHeight,
    this.onMetronome,
    this.onReturnToSong,
    this.onPitch,
    this.onSelectVariant,
    this.readingStyle,
    this.bottomInset = 0,
    this.compact = false,
  });
  final PlayerController controller;
  final double maximumHeight, workingHeight, bottomInset;
  final bool compact;
  final VoidCallback? onMetronome, onReturnToSong, onPitch;
  final ValueChanged<AudioVariant>? onSelectVariant;
  final TextStyle? readingStyle;
  @override
  State<SongsPlayerSheet> createState() => _SongsPlayerSheetState();
}

class _SongsPlayerSheetState extends State<SongsPlayerSheet>
    with SingleTickerProviderStateMixin {
  late final AnimationController _extent;
  bool _dragging = false;
  final _contentKey = GlobalKey();
  double? _measuredWorkingHeight;
  bool _measureScheduled = false;
  late PlayerPresentation _presentation;
  double get _minimum => (widget.compact ? 21 : 30) + widget.bottomInset;
  double get _max =>
      widget.maximumHeight < _minimum ? _minimum : widget.maximumHeight;
  double get _working =>
      (_measuredWorkingHeight ?? widget.workingHeight).clamp(_minimum, _max);
  double _fraction(double height) => _max <= _minimum
      ? 0
      : ((height - _minimum) / (_max - _minimum)).clamp(0.0, 1.0);
  double get _height => _minimum + (_max - _minimum) * _extent.value;
  double _target(PlayerPresentation mode) => mode == PlayerPresentation.hidden
      ? 0
      : mode == PlayerPresentation.expanded
      ? 1
      : _fraction(_working);
  @override
  void initState() {
    super.initState();
    _presentation = widget.controller.presentation;
    _extent = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 200),
      value: _target(_presentation),
    );
    widget.controller.addListener(_changed);
    _scheduleMeasure();
  }

  @override
  void didUpdateWidget(SongsPlayerSheet old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller) {
      old.controller.removeListener(_changed);
      widget.controller.addListener(_changed);
    }
    if (!_dragging &&
        (old.maximumHeight != widget.maximumHeight ||
            old.workingHeight != widget.workingHeight)) {
      _extent.value = _target(widget.controller.presentation);
    }
  }

  void _scheduleMeasure() {
    if (_measureScheduled) return;
    _measureScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _measureScheduled = false;
      if (!mounted ||
          _dragging ||
          widget.controller.presentation != PlayerPresentation.working) {
        return;
      }
      final box = _contentKey.currentContext?.findRenderObject();
      if (box is! RenderBox || !box.hasSize || !box.size.height.isFinite) {
        return;
      }
      final height = box.size.height + _minimum;
      if (_measuredWorkingHeight != null &&
          (_measuredWorkingHeight! - height).abs() < .5) {
        return;
      }
      _measuredWorkingHeight = height;
      _extent.animateTo(
        _target(PlayerPresentation.working),
        curve: Curves.easeOutCubic,
      );
    });
  }

  void _changed() {
    if (!mounted) return;
    if (!widget.controller.hasTrack) {
      _measuredWorkingHeight = null;
    }
    if (widget.controller.hasTrack &&
        widget.controller.presentation == PlayerPresentation.working &&
        _measuredWorkingHeight == null) {
      _scheduleMeasure();
    }
    final next = widget.controller.presentation;
    if (next != _presentation) {
      _presentation = next;
      if (!_dragging) {
        _extent.animateTo(_target(next), curve: Curves.easeOutCubic);
        _scheduleMeasure();
      }
    }
  }

  void _start(DragStartDetails details) {
    _dragging = true;
    _extent.stop();
    widget.controller.expand();
  }

  void _update(DragUpdateDetails details) {
    if (_max <= _minimum) return;
    _extent.value = (_extent.value - details.delta.dy / (_max - _minimum))
        .clamp(0.0, 1.0);
  }

  void _finish(DragEndDetails details) {
    final projected = (_height - (details.primaryVelocity ?? 0) * .10).clamp(
      _minimum,
      _max,
    );
    final targets = [_minimum, _working, _max]
      ..sort((a, b) => (a - projected).abs().compareTo((b - projected).abs()));
    _dragging = false;
    if (targets.first == _minimum) {
      unawaited(widget.controller.hideToHandle());
    } else if (targets.first == _max) {
      widget.controller.expand();
    } else {
      widget.controller.reveal();
    }
    _extent.animateTo(
      _target(widget.controller.presentation),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.controller,
    builder: (context, _) {
      if (!widget.controller.hasTrack) return const SizedBox.shrink();
      return AnimatedBuilder(
        animation: _extent,
        builder: (context, _) => SizedBox(
          key: const ValueKey('player-sheet-frame'),
          height: _height,
          child: Material(
            color: Theme.of(context).colorScheme.surface,
            elevation: 5,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
            clipBehavior: Clip.antiAlias,
            child: Padding(
              padding: EdgeInsets.only(bottom: widget.bottomInset),
              child: Column(
                children: [
                  GestureDetector(
                    key: const ValueKey('player-sheet-handle'),
                    behavior: HitTestBehavior.opaque,
                    onVerticalDragStart: _start,
                    onVerticalDragUpdate: _update,
                    onVerticalDragEnd: _finish,
                    onVerticalDragCancel: () => _finish(DragEndDetails()),
                    onTap: () {
                      if (widget.controller.presentation ==
                          PlayerPresentation.hidden) {
                        widget.controller.reveal();
                      } else if (widget.controller.presentation ==
                          PlayerPresentation.expanded) {
                        widget.controller.reveal();
                      } else {
                        widget.controller.expand();
                      }
                    },
                    child: Semantics(
                      button: true,
                      label: 'Потянуть проигрыватель вверх или вниз',
                      child: SizedBox(
                        height: widget.compact ? 21 : 30,
                        width: double.infinity,
                        child: Center(
                          child: Container(
                            width: 48,
                            height: 4,
                            decoration: BoxDecoration(
                              color: Theme.of(context).colorScheme.outline,
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  if (_height > _minimum)
                    Expanded(
                      child: SingleChildScrollView(
                        child:
                            NotificationListener<SizeChangedLayoutNotification>(
                              onNotification: (_) {
                                _scheduleMeasure();
                                return false;
                              },
                              child: SizeChangedLayoutNotifier(
                                key: _contentKey,
                                child: SongsPlayer(
                                  controller: widget.controller,
                                  showHandle: false,
                                  onMetronome: widget.onMetronome,
                                  onPitch: widget.onPitch,
                                  onSelectVariant: widget.onSelectVariant,
                                  onReturnToSong: widget.onReturnToSong,
                                  readingStyle: widget.readingStyle,
                                  compact: widget.compact,
                                  lyricsViewportHeight: (_height - _working)
                                      .clamp(
                                        widget.compact ? 32.0 : 80.0,
                                        _max,
                                      ),
                                ),
                              ),
                            ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
    },
  );
  @override
  void dispose() {
    widget.controller.removeListener(_changed);
    _extent.dispose();
    super.dispose();
  }
}

class SongsPlayer extends StatefulWidget {
  const SongsPlayer({
    super.key,
    required this.controller,
    this.onMetronome,
    this.onReturnToSong,
    this.onPitch,
    this.onSelectVariant,
    this.readingStyle,
    this.lyricsViewportHeight,
    this.showHandle = true,
    this.compact = false,
  });

  final PlayerController controller;
  final VoidCallback? onMetronome;
  final VoidCallback? onReturnToSong;
  final VoidCallback? onPitch;
  final ValueChanged<AudioVariant>? onSelectVariant;
  final TextStyle? readingStyle;
  final double? lyricsViewportHeight;
  final bool showHandle, compact;

  @override
  State<SongsPlayer> createState() => _SongsPlayerState();
}

class _SongsPlayerState extends State<SongsPlayer> {
  double? _dragSeconds;
  String? _dragTrack;
  int _dragRevision = 0;
  Future<void> _commitSeek(double seconds, String track) async {
    final p = widget.controller;
    if (track != '${p.playingFolderId}\u0000${p.playingFileName}' ||
        !p.canSeek) {
      return;
    }
    final revision = ++_dragRevision;
    setState(() {
      _dragTrack = track;
      _dragSeconds = seconds;
    });
    await p.seekTo(Duration(milliseconds: (seconds * 1000).round()));
    if (mounted && revision == _dragRevision) {
      setState(() => _dragSeconds = null);
    }
  }

  void _compactSpeed(BuildContext context, PlayerController player) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (c) => StatefulBuilder(
        builder: (c, update) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text('Скорость ${player.speed.toStringAsFixed(2)}×'),
                Slider(
                  key: const ValueKey('playback-speed'),
                  min: .5,
                  max: 1.5,
                  divisions: 100,
                  value: player.speed,
                  onChanged: (v) {
                    player.setSpeed(v);
                    update(() {});
                  },
                ),
                TextButton(
                  onPressed: () {
                    player.setSpeed(1);
                    update(() {});
                  },
                  child: const Text('Обычная скорость'),
                ),
                TextButton(
                  onPressed: () => Navigator.pop(c),
                  child: const Text('Готово'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  String _readingMode = 'original';

  void _chooseTrack(BuildContext context, PlayerController player) {
    final variants = player.playingSong?.variants ?? const <AudioVariant>[];
    if (widget.onSelectVariant == null || variants.isEmpty) {
      widget.onReturnToSong?.call();
      return;
    }
    showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(sheet).height * .65,
        ),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 20),
          children: [
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                'Выбрать запись',
                style: Theme.of(sheet).textTheme.titleMedium,
              ),
            ),
            for (final variant in variants)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                  selected: player.sourceFileName == variant.file.name,
                  selectedTileColor: Theme.of(sheet)
                      .colorScheme
                      .primaryContainer,
                  title: Text(
                    variant.displayName,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: player.sourceFileName == variant.file.name
                      ? const Icon(Icons.check)
                      : null,
                  onTap: () {
                    Navigator.pop(sheet);
                    widget.onSelectVariant!(variant);
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _lyrics(PlayerController player) {
    final translation =
        player.playingSong?.meta['translation']?.toString() ?? '';
    final mode = translation.trim().isEmpty ? 'original' : _readingMode;
    final original = TimedLyrics(
      song: player.playingSong!,
      text: player.lyrics!,
      trackName: player.sourceFileName,
      compatibleSourceTrack: player.compatibleTimingSource,
      position: player.position,
      style: widget.readingStyle,
      onSeek: (_, seconds) =>
          player.seekAndPlay(Duration(milliseconds: (seconds * 1000).round())),
    );
    final translated = FormattedLyrics(translation, style: widget.readingStyle);
    if (mode == 'translation') return translated;
    if (mode == 'both') {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: original),
          const SizedBox(width: 16),
          Expanded(child: translated),
        ],
      );
    }
    return original;
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.controller,
    builder: (context, _) {
      final player = widget.controller;
      if (!player.hasTrack) return const SizedBox.shrink();
      if (player.presentation == PlayerPresentation.hidden) {
        return GestureDetector(
          onTap: player.reveal,
          onVerticalDragEnd: (d) {
            if ((d.primaryVelocity ?? 0) < 0) player.reveal();
          },
          child: Semantics(
            button: true,
            label: 'Открыть проигрыватель',
            child: SizedBox(
              height: 30,
              width: double.infinity,
              child: Center(
                child: Container(
                  width: 48,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.outline,
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
              ),
            ),
          ),
        );
      }
      final track = '${player.playingFolderId}\u0000${player.playingFileName}';
      if (_dragTrack != track || !player.canSeek) _dragSeconds = null;
      final total = player.duration.inMilliseconds / 1000;
      final current = (_dragSeconds ?? player.position.inMilliseconds / 1000)
          .clamp(0.0, total > 0 ? total : 1.0);
      final colors = Theme.of(context).colorScheme;
      final small = widget.compact;
      final tight = small && MediaQuery.sizeOf(context).height < 300;
      const controlExtent = 44.0;
      final headExtent = tight
          ? 24.0
          : (MediaQuery.sizeOf(context).width < 300 ? 36.0 : 44.0);
      final headStyle = IconButton.styleFrom(
        minimumSize: Size.square(headExtent),
        maximumSize: Size.square(headExtent),
        padding: const EdgeInsets.all(2),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      );
      final translation =
          player.playingSong?.meta['translation']?.toString() ?? '';
      final content = Padding(
        padding: EdgeInsets.fromLTRB(12, small ? 0 : 2, 12, tight ? 0 : 6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (widget.showHandle)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => player.presentation == PlayerPresentation.expanded
                    ? player.reveal()
                    : player.expand(),
                child: SizedBox(
                  height: 20,
                  child: Center(
                    child: Container(
                      width: 48,
                      height: 4,
                      decoration: BoxDecoration(
                        color: colors.outlineVariant,
                        borderRadius: BorderRadius.circular(4),
                      ),
                    ),
                  ),
                ),
              ),
            Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: () => _chooseTrack(context, player),
                    borderRadius: BorderRadius.circular(8),
                    child: Padding(
                      padding: EdgeInsets.symmetric(vertical: tight ? 0 : 4),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            player.songTitle!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontFamily: 'Lora',
                              fontSize: 15,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                          if (!tight && MediaQuery.sizeOf(context).width >= 300)
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    player.variantName ?? '',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: colors.onSurfaceVariant,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 2),
                                Icon(
                                  Icons.expand_more,
                                  size: 14,
                                  color: colors.onSurfaceVariant,
                                ),
                              ],
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
                if (widget.onReturnToSong != null)
                  SizedBox(
                    width: 48,
                    child: TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: Size(48, headExtent),
                        padding: const EdgeInsets.symmetric(horizontal: 3),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        textStyle: const TextStyle(fontSize: 11),
                      ),
                      onPressed: widget.onReturnToSong,
                      child: const FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text('К песне'),
                      ),
                    ),
                  ),
                PopupMenuButton<String>(
                  style: headStyle,
                  padding: const EdgeInsets.all(4),
                  tooltip: 'Текст песни',
                  icon: const LyricsModeIcon(),
                  enabled: player.lyrics != null,
                  onSelected: (mode) {
                    setState(() => _readingMode = mode);
                    player.expand();
                  },
                  itemBuilder: (_) => [
                    PopupMenuItem(
                      value: 'original',
                      child: Text(
                        _readingMode == 'original' ? '✓ Оригинал' : 'Оригинал',
                      ),
                    ),
                    if (translation.isNotEmpty)
                      PopupMenuItem(
                        value: 'translation',
                        child: Text(
                          _readingMode == 'translation'
                              ? '✓ Перевод'
                              : 'Перевод',
                        ),
                      ),
                    if (translation.isNotEmpty)
                      PopupMenuItem(
                        value: 'both',
                        child: Text(
                          _readingMode == 'both' ? '✓ Рядом' : 'Рядом',
                        ),
                      ),
                  ],
                ),
                PopupMenuButton<String>(
                  style: headStyle,
                  padding: const EdgeInsets.all(4),
                  tooltip: 'Работа с треком',
                  icon: const Icon(Icons.tune, size: 21),
                  onSelected: (value) {
                    if (value == 'pitch') widget.onPitch?.call();
                    if (value == 'speed') _compactSpeed(context, player);
                  },
                  itemBuilder: (_) => [
                    if (widget.onPitch != null)
                      PopupMenuItem(
                        value: 'pitch',
                        child: Text(
                          'Высота ${player.semitones > 0 ? '+' : ''}${player.semitones}',
                        ),
                      ),
                    PopupMenuItem(
                      value: 'speed',
                      child: Text(
                        'Скорость ${player.speed.toStringAsFixed(2)}×',
                      ),
                    ),
                  ],
                ),
                IconButton(
                  style: headStyle,
                  tooltip: 'Закрыть проигрыватель',
                  onPressed: () => player.hideToHandle(),
                  icon: const Icon(Icons.close, size: 21),
                ),
              ],
            ),
            if (player.isLoading) const LinearProgressIndicator(minHeight: 2),
            if (player.error != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        player.error!,
                        maxLines: 2,
                        style: TextStyle(color: colors.error, fontSize: 12),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Повторить',
                      onPressed: player.retry,
                      icon: const Icon(Icons.refresh),
                    ),
                  ],
                ),
              ),
            Row(
              children: [
                SizedBox(
                  width: 35,
                  child: Text(
                    playbackTime(
                      Duration(milliseconds: (current * 1000).round()),
                    ),
                    style: TextStyle(
                      fontSize: 10,
                      color: colors.onSurfaceVariant,
                    ),
                  ),
                ),
                Expanded(
                  child: LayoutBuilder(
                    builder: (context, box) {
                      double point(double dx) =>
                          (dx / box.maxWidth * total).clamp(0.0, total);
                      return Semantics(
                        slider: true,
                        label: 'Позиция воспроизведения',
                        value: playbackTime(
                          Duration(milliseconds: (current * 1000).round()),
                        ),
                        increasedValue: playbackTime(
                          Duration(
                            milliseconds:
                                ((current + 5).clamp(0, total > 0 ? total : 0) *
                                        1000)
                                    .round(),
                          ),
                        ),
                        decreasedValue: playbackTime(
                          Duration(
                            milliseconds:
                                ((current - 5).clamp(0, total > 0 ? total : 0) *
                                        1000)
                                    .round(),
                          ),
                        ),
                        onIncrease: player.canSeek
                            ? () => player.skip(5)
                            : null,
                        onDecrease: player.canSeek
                            ? () => player.skip(-5)
                            : null,
                        child: GestureDetector(
                          key: const ValueKey('player-waveform-seek'),
                          behavior: HitTestBehavior.opaque,
                          onTapUp: player.canSeek
                              ? (d) => _commitSeek(
                                  point(d.localPosition.dx),
                                  track,
                                )
                              : null,
                          onHorizontalDragStart: player.canSeek
                              ? (d) {
                                  _dragRevision++;
                                  setState(() {
                                    _dragTrack = track;
                                    _dragSeconds = point(d.localPosition.dx);
                                  });
                                }
                              : null,
                          onHorizontalDragUpdate: player.canSeek
                              ? (d) => setState(() {
                                  _dragTrack = track;
                                  _dragSeconds = point(d.localPosition.dx);
                                })
                              : null,
                          onHorizontalDragEnd: player.canSeek
                              ? (_) {
                                  if (_dragSeconds != null) {
                                    unawaited(
                                      _commitSeek(_dragSeconds!, track),
                                    );
                                  }
                                }
                              : null,
                          onHorizontalDragCancel: () {
                            _dragRevision++;
                            setState(() => _dragSeconds = null);
                          },
                          child: SizedBox(
                            height: tight ? 22 : 44,
                            child: CustomPaint(
                              painter: WaveformPainter(
                                player.peaks.isEmpty
                                    ? List.filled(60, .08)
                                    : player.peaks,
                                total > 0 ? current / total : 0,
                                colors.primary,
                                colors.outlineVariant,
                              ),
                              size: Size(box.maxWidth, 44),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
                SizedBox(
                  width: 35,
                  child: Text(
                    playbackTime(player.duration),
                    textAlign: TextAlign.right,
                    style: TextStyle(
                      fontSize: 10,
                      color: colors.onSurfaceVariant,
                    ),
                  ),
                ),
              ],
            ),
            Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 330),
                child: Row(
                  children: [
                    Expanded(
                      child: IconButton(
                        tooltip: 'К началу',
                        onPressed: player.canSeek
                            ? () => player.seekTo(Duration.zero)
                            : null,
                        icon: const Icon(Icons.skip_previous),
                      ),
                    ),
                    Expanded(
                      child: IconButton(
                        tooltip: 'Назад на 5 секунд',
                        onPressed: player.canSeek
                            ? () => player.skip(-5)
                            : null,
                        icon: const Icon(Icons.replay_5),
                      ),
                    ),
                    SizedBox(
                      width: controlExtent,
                      height: controlExtent,
                      child: Center(
                        child: IconButton.filled(
                          tooltip: player.isPlaying ? 'Пауза' : 'Воспроизвести',
                          onPressed: player.isLoading || player.error != null
                              ? null
                              : player.togglePlayback,
                          icon: Icon(
                            player.isPlaying ? Icons.pause : Icons.play_arrow,
                          ),
                        ),
                      ),
                    ),
                    Expanded(
                      child: IconButton(
                        tooltip: 'Вперёд на 5 секунд',
                        onPressed: player.canSeek ? () => player.skip(5) : null,
                        icon: const Icon(Icons.forward_5),
                      ),
                    ),
                    Expanded(
                      child: IconButton(
                        tooltip: player.repeat
                            ? 'Выключить повтор'
                            : 'Повторять запись',
                        isSelected: player.repeat,
                        onPressed: player.toggleRepeat,
                        icon: const Icon(Icons.repeat_one),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (player.presentation == PlayerPresentation.expanded &&
                player.lyrics != null)
              SizedBox(
                height: widget.lyricsViewportHeight ?? 240,
                child: SingleChildScrollView(
                  key: const ValueKey('player-lyrics-scroll'),
                  primary: false,
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: _lyrics(player),
                ),
              ),
          ],
        ),
      );
      final themed = IconButtonTheme(
        data: IconButtonThemeData(
          style: IconButton.styleFrom(
            minimumSize: Size(controlExtent, controlExtent),
            maximumSize: Size(double.infinity, controlExtent),
            padding: const EdgeInsets.all(6),
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          ),
        ),
        child: content,
      );
      return widget.showHandle ? Card(child: themed) : themed;
    },
  );
}

class WaveformPainter extends CustomPainter {
  WaveformPainter(this.peaks, this.progress, this.played, this.remaining);
  final List<double> peaks;
  final double progress;
  final Color played, remaining;
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..strokeWidth = (size.width / peaks.length * .65).clamp(.5, 3.0)
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < peaks.length; i++) {
      p.color = i / peaks.length <= progress ? played : remaining;
      final x = (i + .5) / peaks.length * size.width;
      final h = (peaks[i] * size.height).clamp(2.0, size.height);
      canvas.drawLine(
        Offset(x, (size.height - h) / 2),
        Offset(x, (size.height + h) / 2),
        p,
      );
    }
  }

  @override
  bool shouldRepaint(WaveformPainter old) =>
      old.peaks != peaks ||
      old.progress != progress ||
      old.played != played ||
      old.remaining != remaining;
}
