import 'package:flutter/material.dart';

import 'data.dart';
import 'garden_select.dart';

const noteNames = [
  'До',
  'До♯',
  'Ре',
  'Ми♭',
  'Ми',
  'Фа',
  'Фа♯',
  'Соль',
  'Ля♭',
  'Ля',
  'Си♭',
  'Си',
];
String keyLabel(Map value) =>
    value['tonic'] is num &&
        (value['tonic'] as num).toInt() >= 0 &&
        (value['tonic'] as num).toInt() < 12
    ? '${noteNames[(value['tonic'] as num).toInt()]} ${value['mode'] == 'minor' ? 'минор' : 'мажор'}'
    : 'Тональность не определена';

class TrackAnalysis extends StatefulWidget {
  static void clearCache() => _TrackAnalysisState.clearCache();
  const TrackAnalysis({
    super.key,
    required this.api,
    required this.session,
    required this.folder,
    required this.song,
    required this.variant,
    required this.onRefresh,
  });
  final SongsApi api;
  final Session session;
  final String folder;
  final Song song;
  final AudioVariant variant;
  final Future<void> Function() onRefresh;
  @override
  State<TrackAnalysis> createState() => _TrackAnalysisState();
}

class _TrackAnalysisState extends State<TrackAnalysis> {
  // Serialize bounded server analysis instead of flooding its decoder queue.
  static Future<void> _queue = Future<void>.value();
  static final _cache = <String, Future<Map<String, dynamic>>>{};
  static int _generation = 0;
  static void clearCache() {
    _generation++;
    _cache.clear();
  }

  late Future<Map<String, dynamic>> _analysis;
  String get _identity =>
      '${widget.session.key}/${widget.folder}/${widget.variant.file.name}/${widget.variant.file.size}/${widget.variant.file.modified}';
  Future<Map<String, dynamic>> _load() {
    final api = widget.api,
        session = widget.session,
        folder = widget.folder,
        name = widget.variant.file.name;
    final generation = _generation;
    return _cache.putIfAbsent(_identity, () {
      final result = _queue.then((_) {
        if (generation != _generation) {
          throw const ApiFailure(403, 'Вход изменился.');
        }
        return api.waveform(session, folder, name);
      });
      _queue = result.then<void>((_) {}, onError: (Object _) {});
      if (_cache.length > 64) _cache.remove(_cache.keys.first);
      return result;
    });
  }

  @override
  void initState() {
    super.initState();
    _analysis = _load();
  }

  @override
  void didUpdateWidget(TrackAnalysis old) {
    super.didUpdateWidget(old);
    if (old.session.key != widget.session.key ||
        old.folder != widget.folder ||
        old.variant.file.name != widget.variant.file.name ||
        old.variant.file.modified != widget.variant.file.modified) {
      _analysis = _load();
    }
  }

  Future<void> _correct(Map? initial) async {
    var tonic = (initial?['tonic'] as num?)?.toInt() ?? 0;
    var mode = initial?['mode'] == 'minor' ? 'minor' : 'major';
    final accepted = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, update) => AlertDialog(
          title: const Text('Тональность записи'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              GardenSelect<int>(
                initialValue: tonic,
                isExpanded: true,
                items: [
                  for (var i = 0; i < 12; i++)
                    DropdownMenuItem(value: i, child: Text(noteNames[i])),
                ],
                onChanged: (v) => update(() => tonic = v!),
              ),
              GardenSelect<String>(
                initialValue: mode,
                isExpanded: true,
                items: const [
                  DropdownMenuItem(value: 'major', child: Text('Мажор')),
                  DropdownMenuItem(value: 'minor', child: Text('Минор')),
                ],
                onChanged: (v) => update(() => mode = v!),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c, false),
              child: const Text('Отмена'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(c, true),
              child: const Text('Сохранить'),
            ),
          ],
        ),
      ),
    );
    if (accepted != true || !mounted) return;
    try {
      await widget.api.saveTonality(
        widget.session,
        widget.folder,
        widget.song.key,
        widget.variant.file.name,
        {'tonic': tonic, 'mode': mode, 'confirmed': true},
      );
      if (mounted) await widget.onRefresh();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Не удалось сохранить тональность.')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Map<String, dynamic>>(
    future: _analysis,
    builder: (context, snapshot) {
      final manual = widget.song.meta['tonality'];
      final stored = manual is Map ? manual[widget.variant.file.name] : null;
      final detected =
          snapshot.data?['musicalKey'] ?? snapshot.data?['tonality'];
      final versions = widget.song.meta['audioVersions'];
      final version = versions is Map
          ? versions[widget.variant.file.name]
          : null;
      final shift = version is Map
          ? (version['semitones'] as num?)?.toInt() ?? 0
          : 0;
      final speed = version is Map
          ? (version['speed'] as num?)?.toDouble() ?? 1
          : 1.0;
      final rootKey = version is Map && manual is Map
          ? manual[version['rootTrack']]
          : null;
      final inherited = rootKey is Map && rootKey['tonic'] is num
          ? {
              ...rootKey,
              'tonic': ((rootKey['tonic'] as num).toInt() + shift) % 12,
            }
          : null;
      final key = stored is Map
          ? stored
          : inherited ?? (detected is Map ? detected : null);
      final confirmed = stored is Map || inherited != null;
      final description = [
        if (key != null)
          '${keyLabel(key)}${confirmed ? '' : ' · авто${key['uncertain'] == true ? '?' : ''}'}'
        else if (snapshot.connectionState != ConnectionState.done)
          'Определяем тональность…'
        else
          'Тональность не определена',
        if (version is Map)
          '${shift >= 0 ? '+' : ''}$shift от оригинала${speed != 1 ? ' · ${speed.toStringAsFixed(2)}×' : ''}'
        else
          'оригинал',
      ].join(' · ');
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            description,
            style: TextStyle(
              fontSize: 14,
              height: 1.5,
              color: Theme.of(context).colorScheme.onSurface,
              fontWeight: FontWeight.w500,
            ),
          ),
          if (widget.session.isTeacher)
            InkWell(
              onTap: () => _correct(key),
              child: const Padding(
                padding: EdgeInsets.symmetric(vertical: 6),
                child: Text(
                  'Уточнить тональность',
                  style: TextStyle(
                    fontSize: 12,
                    decoration: TextDecoration.underline,
                  ),
                ),
              ),
            ),
        ],
      );
    },
  );
}
