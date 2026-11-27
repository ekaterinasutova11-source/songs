import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollDirection;

import 'data.dart';
import 'garden_select.dart';
import 'lyrics.dart';
import 'player.dart';

const readingFonts = <String, TextStyle>{
  'Современный': TextStyle(fontFamily: 'Manrope', fontSize: 16, height: 1.9),
  'Книжный': TextStyle(fontFamily: 'Lora', fontSize: 17, height: 1.8),
  'Изящный': TextStyle(fontFamily: 'Cormorant', fontSize: 23, height: 1.6),
  'Простой': TextStyle(fontFamily: 'Roboto', fontSize: 17, height: 1.8),
  'Моноширинный': TextStyle(fontFamily: 'monospace', fontSize: 16, height: 1.8),
  'Классический': TextStyle(fontFamily: 'serif', fontSize: 18, height: 1.9),
  'Контрастный': TextStyle(
    fontFamily: 'sans-serif',
    fontSize: 18,
    fontWeight: FontWeight.w600,
    height: 1.9,
  ),
  'Просторный': TextStyle(
    fontFamily: 'Manrope',
    fontSize: 18,
    letterSpacing: 1.1,
    height: 2.2,
  ),
};
double? parseTimecode(String value) {
  final match = RegExp(r'^(\d{1,4}):([0-5]\d)(?:\.(\d{1,3}))?$')
      .firstMatch(value.trim());
  if (match == null) return null;
  final valueSeconds =
      int.parse(match[1]!) * 60 +
      int.parse(match[2]!) +
      (match[3] == null
          ? 0
          : int.parse(match[3]!) / [1, 10, 100, 1000][match[3]!.length]);
  return valueSeconds <= 86400 ? valueSeconds.toDouble() : null;
}

String timecode(double seconds) {
  final whole = seconds.floor();
  final milliseconds = ((seconds - whole) * 1000).round();
  return '${whole ~/ 60}:${(whole % 60).toString().padLeft(2, '0')}${milliseconds == 0 ? '' : '.${milliseconds.toString().padLeft(3, '0')}'}';
}

String compactTimecode(double seconds) {
  final hundredths = (seconds * 100).floor();
  return '${hundredths ~/ 6000}:${((hundredths ~/ 100) % 60).toString().padLeft(2, '0')}:${(hundredths % 100).toString().padLeft(2, '0')}';
}

double? parseCompactTimecode(String value) {
  final m = RegExp(r'^(\d{1,4}):([0-5]\d):(\d{1,2})$').firstMatch(value.trim());
  if (m == null) return parseTimecode(value);
  final v =
      int.parse(m[1]!) * 60 +
      int.parse(m[2]!) +
      int.parse(m[3]!) / (m[3]!.length == 1 ? 10 : 100);
  return v <= 86400 ? v : null;
}

final _timingDrafts =
    <
      String,
      ({
        String? track,
        List<String> values,
        Object? expected,
        Object? expectedTrack,
        Map<int, double> exact,
        Map<int, String> displays,
      })
    >{};

void clearTimingDrafts() => _timingDrafts.clear();

bool timingDurationsMatch(double? a, double? b) =>
    a != null &&
    b != null &&
    a.isFinite &&
    b.isFinite &&
    a > 0 &&
    b > 0 &&
    (a - b).abs() <= .100001;

Map<String, dynamic>? validTimings(
  Song song,
  String text, {
  String? trackName,
  String? compatibleSourceTrack,
}) {
  final target = song.variants
      .where((v) => v.file.name == trackName)
      .firstOrNull;
  final source = target?.kind == 'plus' ? compatibleSourceTrack : null;
  final bindingName = source ?? trackName;
  final byTrack = song.meta['timingsByTrack'];
  final legacy = song.meta['timings'];
  final raw =
      bindingName != null && byTrack is Map && byTrack[bindingName] is Map
      ? byTrack[bindingName]
      : legacy;
  if (bindingName != null && raw is Map && raw['track'] != bindingName) {
    return null;
  }
  if (raw is! Map) return null;
  final track = song.variants
      .where((v) => v.kind == 'minus' && v.file.name == raw['track'])
      .firstOrNull;
  if (raw['version'] != 1 ||
      track == null ||
      track.file.size != raw['trackSize'] ||
      track.file.modified != raw['trackModified'] ||
      song.lyricsFile?.name != raw['lyrics'] ||
      song.lyricsFile?.modified != raw['lyricsModified'] ||
      raw['lines'] is! List) {
    return null;
  }
  final lines = text.replaceFirst('\ufeff', '').split(RegExp(r'\r?\n'));
  final seen = <int>{};
  for (final entry in raw['lines'] as List) {
    if (entry is! Map || entry['line'] is! int || entry['seconds'] is! num) {
      return null;
    }
    final i = entry['line'] as int;
    final seconds = (entry['seconds'] as num).toDouble();
    if (i < 0 ||
        i >= lines.length ||
        !seen.add(i) ||
        !seconds.isFinite ||
        seconds < 0 ||
        seconds > 86400 ||
        entry['text'] != lines[i]) {
      return null;
    }
  }
  return {
    ...Map<String, dynamic>.from(raw),
    if (source != null) 'track': trackName,
  };
}

// Carry styles across line breaks while giving each row its own safe markup.
List<String> styledLines(String text) {
  final lines = <StringBuffer>[StringBuffer()];
  var endsWithStar = false;
  for (final run in parseLyrics(text.replaceAll('\r\n', '\n'))) {
    final chunks = run.text.split('\n');
    for (var i = 0; i < chunks.length; i++) {
      var part = chunks[i]
          .replaceAll('\\', r'\\')
          .replaceAll('*', r'\*')
          .replaceAll('_', r'\_')
          .replaceAll('=', r'\=')
          .replaceAll('[', r'\[');
      // Keep boundary spaces outside syntax delimiters.
      final m = RegExp(r'^(\s*)(.*?)(\s*)$', dotAll: true).firstMatch(part)!;
      part = m[2]!;
      if (part.isNotEmpty) {
        if (run.italic) part = '*$part*';
        if (run.bold) part = '**$part**';
        if (run.underline) part = '__${part}__';
        if (run.marked) part = '==$part==';
        if (run.highlight != null) part = '[mark=${run.highlight}]$part[/mark]';
        if (run.color != null) {
          part = run.color!.startsWith('#')
              ? '[color=${run.color}]$part[/color]'
              : '[${run.color}]$part[/${run.color}]';
        }
      }
      final formatted = '${m[1]}$part${m[3]}';
      if (formatted.isNotEmpty) {
        // The stored grammar reads ** before *. Keep adjacent run delimiters
        // separate without adding a space/character or changing text color.
        if (endsWithStar && formatted.startsWith('*')) {
          lines.last.write('[color=#000000][/color]');
        }
        lines.last.write(formatted);
        endsWithStar = formatted.endsWith('*');
      }
      if (i < chunks.length - 1) {
        lines.add(StringBuffer());
        endsWithStar = false;
      }
    }
  }
  return lines.map((l) => l.toString()).toList();
}

class TimedLyrics extends StatefulWidget {
  const TimedLyrics({
    super.key,
    required this.song,
    required this.text,
    required this.onSeek,
    this.style,
    this.position,
    this.trackName,
    this.compatibleSourceTrack,
  });
  final Song song;
  final String text;
  final TextStyle? style;
  final Duration? position;
  final String? trackName;
  final String? compatibleSourceTrack;
  final void Function(AudioVariant, double) onSeek;
  @override
  State<TimedLyrics> createState() => _TimedLyricsState();
}

int? activeTimingLine(Map<String, dynamic>? timings, Duration? position) {
  if (timings == null || position == null) return null;
  final seconds = position.inMicroseconds / 1000000;
  int? line;
  double found = -1;
  for (final row in timings['lines'] as List) {
    final time = (row['seconds'] as num).toDouble();
    if (time <= seconds && time >= found) {
      found = time;
      line = row['line'] as int;
    }
  }
  return line;
}

class _TimedLyricsState extends State<TimedLyrics> {
  bool following = true;
  final rowKeys = <int, GlobalKey>{};
  final highlightStack = GlobalKey();
  Rect? highlightRect;
  ScrollPosition? scroll;
  int? active;
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = Scrollable.maybeOf(context)?.position;
    if (next != scroll) {
      scroll?.isScrollingNotifier.removeListener(_onScroll);
      scroll?.removeListener(_onScroll);
      scroll = next;
      scroll?.isScrollingNotifier.addListener(_onScroll);
      scroll?.addListener(_onScroll);
    }
  }

  void _measureHighlight() {
    if (!mounted || active == null) return;
    final row = rowKeys[active]?.currentContext?.findRenderObject();
    final stack = highlightStack.currentContext?.findRenderObject();
    if (row is! RenderBox ||
        stack is! RenderBox ||
        !row.hasSize ||
        !stack.hasSize) {
      return;
    }
    final next = row.localToGlobal(Offset.zero, ancestor: stack) & row.size;
    if (highlightRect == null ||
        (highlightRect!.top - next.top).abs() > .5 ||
        (highlightRect!.height - next.height).abs() > .5) {
      setState(() => highlightRect = next);
    }
  }

  void _onScroll() {
    if (following &&
        scroll?.isScrollingNotifier.value == true &&
        scroll?.userScrollDirection != ScrollDirection.idle &&
        mounted) {
      setState(() => following = false);
    }
  }

  void _follow() {
    final context = rowKeys[active]?.currentContext;
    if (!following || context == null) return;
    final target = context.findRenderObject();
    if (target == null || scroll == null) return;
    // Scroll only this reader, never all ancestor viewports (the player
    // transport must stay in place above the independently scrolling lyrics).
    scroll!.ensureVisible(
      target,
      duration: const Duration(milliseconds: 250),
      alignment: .35,
    );
  }

  @override
  void didUpdateWidget(TimedLyrics old) {
    super.didUpdateWidget(old);
    if (old.trackName != widget.trackName || old.song.key != widget.song.key) {
      following = true;
    }
  }

  @override
  void dispose() {
    scroll?.isScrollingNotifier.removeListener(_onScroll);
    scroll?.removeListener(_onScroll);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final song = widget.song, text = widget.text, style = widget.style;
    final onSeek = widget.onSeek;
    final timings = validTimings(
      song,
      text,
      trackName: widget.trackName,
      compatibleSourceTrack: widget.compatibleSourceTrack,
    );
    final next = activeTimingLine(timings, widget.position);
    if (active != next) {
      active = next;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _follow();
      });
    }

    if (timings == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (song.meta['timings'] != null)
            const Padding(
              padding: EdgeInsets.only(bottom: 12),
              child: Text('Текст или минусовка изменились. Обновите таймкоды.'),
            ),
          FormattedLyrics(text, style: style),
        ],
      );
    }
    final values = {
      for (final row in timings['lines'] as List)
        row['line'] as int: (row['seconds'] as num).toDouble(),
    };
    final track = song.variants.firstWhere(
      (v) => v.file.name == timings['track'],
    );
    final lines = styledLines(text);
    WidgetsBinding.instance.addPostFrameCallback((_) => _measureHighlight());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (widget.position != null)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () {
                setState(() => following = true);
                _follow();
              },
              icon: Icon(
                following ? Icons.my_location : Icons.location_searching,
              ),
              label: Text(
                following ? 'Следуем за музыкой' : 'Вернуться к текущей строке',
              ),
            ),
          ),
        Stack(
          key: highlightStack,
          children: [
            if (highlightRect != null && active != null)
              AnimatedPositioned(
                key: const ValueKey('timing-active-highlight'),
                duration: MediaQuery.disableAnimationsOf(context)
                    ? Duration.zero
                    : const Duration(milliseconds: 240),
                curve: Curves.easeInOutCubic,
                top: highlightRect!.top,
                left: 0,
                right: 0,
                height: highlightRect!.height,
                child: IgnorePointer(
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.primaryContainer
                          .withValues(alpha: .55),
                      borderRadius: BorderRadius.circular(8),
                    ),
                  ),
                ),
              ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var i = 0; i < lines.length; i++)
                  InkWell(
                    key: rowKeys.putIfAbsent(i, () => GlobalKey()),
                    onTap: values.containsKey(i)
                        ? () => onSeek(track, values[i]!)
                        : null,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SizedBox(
                            width: 62,
                            child: values.containsKey(i)
                                ? Padding(
                                    padding: const EdgeInsets.only(top: 5),
                                    child: Text(
                                      compactTimecode(values[i]!),
                                      style: TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .primary,
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                  )
                                : null,
                          ),
                          Expanded(
                            child: IgnorePointer(
                              child: FormattedLyrics(
                                lines[i].isEmpty ? ' ' : lines[i],
                                style: style,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ),
      ],
    );
  }
}

class TimingEditorPage extends StatefulWidget {
  const TimingEditorPage({
    super.key,
    required this.song,
    required this.text,
    required this.save,
    required this.currentPosition,
    this.player,
    this.draftId = '',
    this.style,
    this.playTrack,
    this.saveWithExpected,
    this.saveForTrack,
  });
  final String draftId;
  final TextStyle? style;
  final PlayerController? player;
  final Future<void> Function(AudioVariant)? playTrack;
  final Song song;
  final String text;
  final Future<void> Function(Map<String, dynamic>?) save;
  final Future<void> Function(Map<String, dynamic>?, Object?)? saveWithExpected;
  final Future<void> Function(Map<String, dynamic>?, Object?, String?, Object?)?
  saveForTrack;
  final Duration? Function(String track) currentPosition;
  @override
  State<TimingEditorPage> createState() => _TimingEditorPageState();
}

class _TimingEditorPageState extends State<TimingEditorPage> {
  late final lines = widget.text
      .replaceFirst('\ufeff', '')
      .split(RegExp(r'\r?\n'));
  late final tracks = widget.song.variants
      .where((v) => v.kind == 'minus')
      .toList();
  late String? track =
      (validTimings(widget.song, widget.text)?['track'] as String?) ??
      tracks.firstOrNull?.file.name;
  late final controls = [
    for (var i = 0; i < lines.length; i++) TextEditingController(),
  ];
  String get _draftKey =>
      '${widget.draftId}:${widget.song.key}:${widget.song.lyricsFile?.modified}';
  late final displayLines = styledLines(widget.text);
  final _originalSeconds = <int, double>{};
  final _originalDisplays = <int, String>{};
  String? _originalTrack;
  late Object? _expectedTimings = widget.song.meta['timings'];
  Object? _expectedTrackTimings;
  bool _saved = false;
  bool _saving = false;
  bool _allowPop = false;
  late String? _initialTrack;
  late List<String> _initialValues;
  int _trackRevision = 0;
  bool get _dirty =>
      track != _initialTrack ||
      List.generate(
        controls.length,
        (i) => i,
      ).any((i) => controls[i].text != _initialValues[i]);
  String? _error;
  @override
  void initState() {
    super.initState();
    final data = validTimings(widget.song, widget.text);
    if (data != null) {
      for (final line in data['lines'] as List) {
        _originalSeconds[line['line'] as int] = (line['seconds'] as num)
            .toDouble();
        controls[line['line'] as int].text = compactTimecode(
          (line['seconds'] as num).toDouble(),
        );
      }
    }
    _originalTrack = track;
    _expectedTrackTimings =
        (widget.song.meta['timingsByTrack'] as Map?)?[track];
    for (final i in _originalSeconds.keys) {
      _originalDisplays[i] = controls[i].text;
    }
    final draft = _timingDrafts[_draftKey];
    if (draft != null && draft.values.length == controls.length) {
      track = draft.track;
      _expectedTimings = draft.expected;
      _expectedTrackTimings = draft.expectedTrack;
      _originalTrack = draft.track;
      _originalSeconds
        ..clear()
        ..addAll(draft.exact);
      _originalDisplays
        ..clear()
        ..addAll(draft.displays);
      for (var i = 0; i < controls.length; i++) {
        controls[i].text = draft.values[i];
      }
    }
    _initialTrack = track;
    _initialValues = controls.map((c) => c.text).toList();
    for (final c in controls) {
      c.addListener(_changed);
    }
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  Future<void> _leave() async {
    if (!_saving && mounted) {
      setState(() => _allowPop = true);
      Navigator.pop(context);
    }
  }

  Future<void> _changeTrack(String? value) async {
    if (value == null || value == track || _saving) return;
    var change = true;
    if (_dirty) {
      change =
          await showDialog<bool>(
            context: context,
            builder: (c) => AlertDialog(
              title: const Text('Сменить минусовку?'),
              content: const Text(
                'Несохранённые изменения этой записи будут сброшены. Сохранённые таймкоды каждой версии останутся.',
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(c, false),
                  child: const Text('Отмена'),
                ),
                TextButton(
                  onPressed: () => Navigator.pop(c, true),
                  child: const Text('Сменить'),
                ),
              ],
            ),
          ) ??
          false;
    }
    if (!mounted || !change) return;
    final saved = validTimings(widget.song, widget.text, trackName: value);
    setState(() {
      _trackRevision++;
      track = value;
      _expectedTrackTimings =
          (widget.song.meta['timingsByTrack'] as Map?)?[value];
      _originalTrack = value;
      _originalSeconds.clear();
      _originalDisplays.clear();
      for (final c in controls) {
        c.clear();
      }
      for (final row in saved?['lines'] as List? ?? []) {
        final i = row['line'] as int;
        final seconds = (row['seconds'] as num).toDouble();
        controls[i].text = compactTimecode(seconds);
        _originalSeconds[i] = seconds;
        _originalDisplays[i] = controls[i].text;
      }
      _initialTrack = track;
      _initialValues = controls.map((c) => c.text).toList();
    });
    final selected = tracks.where((v) => v.file.name == value).firstOrNull;
    if (selected != null && widget.playTrack != null) {
      try {
        await widget.playTrack!(selected);
      } catch (_) {
        if (mounted) {
          setState(
            () => _error =
                'Не удалось включить выбранную минусовку. Попробуйте ещё раз.',
          );
        }
      }
    }
  }

  Future<void> _save({bool clear = false}) async {
    if (_saving) return;
    Map<String, dynamic>? data;
    if (!clear) {
      final selected = tracks.where((v) => v.file.name == track).firstOrNull;
      if (selected == null || widget.song.lyricsFile == null) {
        setState(() => _error = 'Добавьте минусовку и сохраните текст песни.');
        return;
      }
      final values = <Map<String, dynamic>>[];
      for (var i = 0; i < lines.length; i++) {
        final value = controls[i].text.trim();
        if (value.isEmpty) continue;
        final seconds =
            track == _originalTrack &&
                value == _originalDisplays[i] &&
                _originalSeconds.containsKey(i)
            ? _originalSeconds[i]
            : parseCompactTimecode(value);
        if (seconds == null) {
          setState(() => _error = 'Строка ${i + 1}: введите время вида 02:33.');
          return;
        }
        values.add({'line': i, 'seconds': seconds, 'text': lines[i]});
      }
      data = {
        'version': 1,
        'track': selected.file.name,
        'trackSize': selected.file.size,
        'trackModified': selected.file.modified,
        'lyrics': widget.song.lyricsFile!.name,
        'lyricsModified': widget.song.lyricsFile!.modified,
        'lines': values,
      };
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      if (widget.saveForTrack != null) {
        await widget.saveForTrack!(
          data,
          _expectedTimings,
          track,
          _expectedTrackTimings,
        );
      } else if (widget.saveWithExpected != null) {
        await widget.saveWithExpected!(data, _expectedTimings);
      } else {
        await widget.save(data);
      }
      _saved = true;
      _timingDrafts.remove(_draftKey);
      if (mounted) {
        setState(() => _allowPop = true);
        Navigator.pop(context, true);
      }
    } on ApiFailure catch (e) {
      if (mounted) {
        setState(
          () => _error = e.status == 409
              ? 'Таймкоды, текст или минусовка уже изменились. Черновик сохранён; обновите материалы перед повтором.'
              : e.message,
        );
      }
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Не удалось сохранить. Проверьте интернет.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !_saving && (_allowPop || !_dirty),
    onPopInvokedWithResult: (didPop, result) {
      if (!didPop) _leave();
    },
    child: Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: _saving ? null : _leave),
        title: const Text(
          'Таймкоды строк',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          TextButton(
            onPressed: _saving ? null : () => _save(),
            child: Text(_saving ? 'Сохраняем…' : 'Сохранить'),
          ),
        ],
      ),
      bottomNavigationBar: widget.player == null
          ? null
          : _TimingPlaybackBar(
              player: widget.player!,
              track: track,
              isSelected: () =>
                  track != null && widget.currentPosition(track!) != null,
              playTrack: () {
                final v = tracks.where((v) => v.file.name == track).firstOrNull;
                if (v != null) widget.playTrack?.call(v);
              },
            ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'Выберите минусовку и укажите время у нужных строк. «Сейчас» берёт позицию этой записи из плеера.',
            ),
            const SizedBox(height: 12),
            GardenSelect<String>(
              key: ValueKey('timing-track-$track-$_trackRevision'),
              initialValue: track,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Минусовка'),
              items: [
                for (final v in tracks)
                  DropdownMenuItem(
                    value: v.file.name,
                    child: Text(
                      v.displayName,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: _saving ? null : _changeTrack,
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  _error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ),
            for (var i = 0; i < lines.length; i++)
              if (lines[i].trim().isNotEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      FormattedLyrics(displayLines[i], style: widget.style),
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: controls[i],
                              enabled: !_saving,
                              keyboardType: TextInputType.datetime,
                              decoration: InputDecoration(
                                labelText: 'Строка ${i + 1}: м:сс:сотые',
                                hintText: '02:33',
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          TextButton(
                            onPressed: _saving
                                ? null
                                : () {
                                    final position = track == null
                                        ? null
                                        : widget.currentPosition(track!);
                                    if (position == null) {
                                      setState(
                                        () => _error = 'Сначала включите выбранную минусовку.',
                                      );
                                    } else {
                                      final seconds =
                                          position.inMicroseconds / 1000000;
                                      final display = compactTimecode(seconds);
                                      _originalTrack = track;
                                      _originalSeconds[i] = seconds;
                                      _originalDisplays[i] = display;
                                      controls[i].text = display;
                                    }
                                  },
                            child: const Text('Сейчас'),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
            TextButton(
              onPressed: _saving ? null : () => _save(clear: true),
              child: const Text('Убрать все таймкоды'),
            ),
          ],
        ),
      ),
    ),
  );
  @override
  void dispose() {
    if (!_saved && _dirty) {
      _timingDrafts[_draftKey] = (
        track: track,
        values: controls.map((c) => c.text).toList(),
        expected: _expectedTimings,
        expectedTrack: _expectedTrackTimings,
        exact: Map.of(_originalSeconds),
        displays: Map.of(_originalDisplays),
      );
    }
    for (final c in controls) {
      c.dispose();
    }
    super.dispose();
  }
}

/// A bounded bottom bar: Slider's unconstrained height must never consume the
/// Scaffold body. A drag is local until release, then emits exactly one seek.
class _TimingPlaybackBar extends StatefulWidget {
  const _TimingPlaybackBar({
    required this.player,
    required this.track,
    required this.isSelected,
    required this.playTrack,
  });
  final PlayerController player;
  final String? track;
  final bool Function() isSelected;
  final VoidCallback playTrack;
  @override
  State<_TimingPlaybackBar> createState() => _TimingPlaybackBarState();
}

class _TimingPlaybackBarState extends State<_TimingPlaybackBar> {
  double? _drag;
  int _revision = 0;
  @override
  void didUpdateWidget(_TimingPlaybackBar old) {
    super.didUpdateWidget(old);
    if (old.track != widget.track) {
      _drag = null;
      _revision++;
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SizedBox(
      height: 64,
      child: Material(
        elevation: 8,
        child: ListenableBuilder(
          listenable: widget.player,
          builder: (context, _) {
            final p = widget.player, same = widget.isSelected();
            final max = same && p.duration.inMilliseconds > 0
                ? p.duration.inMilliseconds.toDouble()
                : 1.0;
            final current =
                (_drag ?? (same ? p.position.inMilliseconds.toDouble() : 0))
                    .clamp(0.0, max);
            return Row(
              children: [
                IconButton(
                  tooltip: same && p.isPlaying ? 'Пауза' : 'Воспроизвести',
                  icon: Icon(
                    same && p.isPlaying ? Icons.pause : Icons.play_arrow,
                  ),
                  onPressed: () {
                    if (same) {
                      p.togglePlayback();
                    } else {
                      widget.playTrack();
                    }
                  },
                ),
                Expanded(
                  child: Slider(
                    value: current,
                    max: max,
                    onChangeStart: same && p.canSeek
                        ? (v) {
                            _revision++;
                            setState(() => _drag = v);
                          }
                        : null,
                    onChanged: same && p.canSeek
                        ? (v) => setState(() => _drag = v)
                        : null,
                    onChangeEnd: same && p.canSeek
                        ? (v) async {
                            final revision = _revision;
                            await p.seekTo(Duration(milliseconds: v.round()));
                            if (mounted && revision == _revision) {
                              setState(() => _drag = null);
                            }
                          }
                        : null,
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.only(right: 12),
                  child: Text(
                    compactTimecode(current / 1000),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    ),
  );
}
