import 'dart:async';

import 'package:flutter/material.dart';

import 'metronome_controller.dart';
import 'garden_select.dart';
export 'metronome_controller.dart';

class MetronomeIcon extends StatelessWidget {
  const MetronomeIcon({super.key});
  @override
  Widget build(BuildContext context) => CustomPaint(
    size: const Size(24, 24),
    painter: _MetroPainter(Theme.of(context).colorScheme.onSurface),
  );
}

class _MetroPainter extends CustomPainter {
  const _MetroPainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size s) {
    final p = Paint()
      ..color = color
      ..strokeWidth = 1.8
      ..style = PaintingStyle.stroke;
    canvas.drawPath(
      Path()
        ..moveTo(5, 21)
        ..lineTo(9, 3)
        ..lineTo(15, 3)
        ..lineTo(19, 21)
        ..close(),
      p,
    );
    canvas.drawLine(const Offset(12, 18), const Offset(19, 5), p);
    canvas.drawLine(const Offset(14, 10), const Offset(19, 12), p);
    canvas.drawLine(const Offset(4, 22), const Offset(20, 22), p);
  }

  @override
  bool shouldRepaint(_MetroPainter old) => color != old.color;
}

class MetronomeButton extends StatelessWidget {
  const MetronomeButton({
    super.key,
    required this.controller,
    required this.onPressed,
  });
  final MetronomeController controller;
  final VoidCallback onPressed;
  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: controller,
    builder: (context, _) => OutlinedButton.icon(
      onPressed: onPressed,
      icon: const MetronomeIcon(),
      label: Text(controller.status),
    ),
  );
}

/// The shared controller survives this sheet. Its owner stops it on logout.
class MetronomePanel extends StatefulWidget {
  const MetronomePanel({
    super.key,
    this.controller,
    this.expanded = true,
    this.initialBpm = 80,
    this.isTeacher = false,
    this.analyzeTempo,
    this.linkedState,
    this.linkedEnabledState,
    this.trackAvailable = false,
    this.onLinkChanged,
    this.onToggleLinked,
    this.onAlign,
    this.onSaveTempo,
    this.onTempoDetected,
    this.onBpmChanged,
  });
  final MetronomeController? controller;
  final bool expanded;
  final int initialBpm;
  final bool isTeacher;
  final Future<Map<String, dynamic>?> Function()? analyzeTempo;
  final bool Function()? linkedState, linkedEnabledState;
  final bool trackAvailable;
  final ValueChanged<bool>? onLinkChanged;
  final VoidCallback? onToggleLinked;
  final Future<void> Function()? onAlign, onSaveTempo;
  final ValueChanged<Map<String, dynamic>>? onTempoDetected;
  final ValueChanged<int>? onBpmChanged;
  @override
  State<MetronomePanel> createState() => _MetronomePanelState();
}

class _MetronomePanelState extends State<MetronomePanel> {
  late final MetronomeController _controller;
  late bool _expanded;
  final _taps = <DateTime>[];
  void _setBpm(int bpm) {
    _controller.setBpm(bpm);
    widget.onBpmChanged?.call(_controller.bpm);
  }

  bool _analyzing = false;
  String? _tempoMessage;
  @override
  void initState() {
    super.initState();
    _controller =
        widget.controller ??
        MetronomeController(
          initialBpm: widget.initialBpm,
          isTeacher: widget.isTeacher,
        );
    _expanded = widget.expanded;
    unawaited(_controller.initialize());
  }

  @override
  void dispose() {
    if (widget.controller == null) _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _controller,
    builder: (context, _) {
      final colors = Theme.of(context).colorScheme;
      final beatColumns = _controller.beats.clamp(1, 4);
      final target =
          Theme.of(context).iconButtonTheme.style?.minimumSize
              ?.resolve({})
              ?.height ??
          48.0;
      final beatExtent =
          ((MediaQuery.sizeOf(context).width - 48 - (beatColumns - 1) * 8) /
                  beatColumns)
              .clamp(32.0, target)
              .toDouble();
      final linked = widget.linkedState?.call() ?? false;
      final enabled = linked
          ? widget.linkedEnabledState?.call() ?? false
          : _controller.isRunning;
      return Align(
        alignment: Alignment.center,
        heightFactor: 1,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              16,
              20,
              20 + MediaQuery.paddingOf(context).bottom,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: () => setState(() => _expanded = !_expanded),
                  child: Row(
                    children: [
                      const MetronomeIcon(),
                      const SizedBox(width: 8),
                      const Expanded(child: Text('Метроном')),
                      TextButton(
                        onPressed: () async {
                          final input = TextEditingController(
                            text: '${_controller.bpm}',
                          );
                          final v = await showDialog<int>(
                            context: context,
                            builder: (c) => AlertDialog(
                              title: const Text('Темп BPM'),
                              content: TextField(
                                controller: input,
                                autofocus: true,
                                keyboardType: TextInputType.number,
                                decoration: const InputDecoration(
                                  helperText:
                                      'От ${MetronomeController.minBpm} до ${MetronomeController.maxBpm}',
                                ),
                              ),
                              actions: [
                                TextButton(
                                  onPressed: () => Navigator.pop(c),
                                  child: const Text('Отмена'),
                                ),
                                FilledButton(
                                  onPressed: () {
                                    final v = int.tryParse(input.text);
                                    if (v != null &&
                                        v >= MetronomeController.minBpm &&
                                        v <= MetronomeController.maxBpm) {
                                      Navigator.pop(c, v);
                                    }
                                  },
                                  child: const Text('Применить'),
                                ),
                              ],
                            ),
                          );
                          if (v != null) _setBpm(v);
                        },
                        child: Text('${_controller.bpm} BPM'),
                      ),
                      IconButton(
                        tooltip: _expanded
                            ? 'Свернуть настройки'
                            : 'Развернуть настройки',
                        onPressed: () => setState(() => _expanded = !_expanded),
                        icon: Icon(
                          _expanded ? Icons.expand_less : Icons.expand_more,
                        ),
                      ),
                    ],
                  ),
                ),
                if (linked)
                  Text(
                    'В записи: ${_controller.effectiveBpm.toStringAsFixed(1)} BPM с учётом скорости',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                if (widget.onLinkChanged != null)
                  SwitchListTile.adaptive(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Вместе с записью'),
                    subtitle: Text(
                      linked
                          ? 'Следует паузе, перемотке и скорости'
                          : 'Самостоятельный метроном',
                    ),
                    value: linked,
                    onChanged: widget.trackAvailable
                        ? (v) {
                            widget.onLinkChanged!(v);
                            setState(() {});
                          }
                        : null,
                  ),
                Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 8,
                  runSpacing: 8,
                  children: List.generate(_controller.beats, (index) {
                    final active = _controller.activeBeats[index];
                    final current = _controller.beat == index + 1;
                    return Semantics(
                      label: 'Доля ${index + 1}',
                      toggled: active,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(24),
                        onTap: () => _controller.toggleBeat(index),
                        child: Container(
                          width: beatExtent,
                          height: beatExtent,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: current
                                ? colors.primary
                                : active
                                ? colors.surfaceContainerHighest
                                : colors.surface,
                            border: Border.all(
                              color: active
                                  ? colors.primary
                                  : colors.outlineVariant,
                            ),
                          ),
                          child: Text(
                            active ? '${index + 1}' : '—',
                            style: TextStyle(
                              color: current
                                  ? colors.onPrimary
                                  : colors.onSurface,
                            ),
                          ),
                        ),
                      ),
                    );
                  }),
                ),
                if (_expanded) ...[
                  TextButton.icon(
                    icon: const Icon(Icons.touch_app_outlined),
                    label: const Text('Настучать темп'),
                    onPressed: () {
                      final now = DateTime.now();
                      if (_taps.isNotEmpty &&
                          now.difference(_taps.last).inMilliseconds > 4000) {
                        _taps.clear();
                      }
                      _taps.add(now);
                      if (_taps.length > 8) _taps.removeAt(0);
                      if (_taps.length > 1) {
                        final ms =
                            now.difference(_taps.first).inMilliseconds /
                            (_taps.length - 1);
                        final bpm = (60000 / ms).round().clamp(
                          MetronomeController.minBpm,
                          MetronomeController.maxBpm,
                        );
                        _setBpm(bpm);
                      }
                    },
                  ),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 8,
                    children: [
                      if (widget.onAlign != null)
                        TextButton.icon(
                          onPressed: () async {
                            await widget.onAlign!();
                            if (mounted) {
                              setState(
                                () => _tempoMessage =
                                    'Доля выровнена; BPM сохранён.',
                              );
                            }
                          },
                          icon: const Icon(Icons.my_location),
                          label: const Text('Попасть в долю'),
                        ),
                      TextButton(
                        onPressed: () => _setBpm((_controller.bpm / 2).round()),
                        child: const Text('½ BPM'),
                      ),
                      TextButton(
                        onPressed: () => _setBpm(_controller.bpm * 2),
                        child: const Text('×2 BPM'),
                      ),
                      if (widget.onSaveTempo != null)
                        TextButton.icon(
                          onPressed: () async {
                            try {
                              await widget.onSaveTempo!();
                              if (mounted) {
                                setState(
                                  () => _tempoMessage =
                                      'Темп сохранён для этой дорожки.',
                                );
                              }
                            } catch (_) {
                              if (mounted) {
                                setState(
                                  () => _tempoMessage =
                                      'Не удалось сохранить темп.',
                                );
                              }
                            }
                          },
                          icon: const Icon(Icons.save_outlined),
                          label: const Text('Сохранить к записи'),
                        ),
                    ],
                  ),
                  if (widget.analyzeTempo != null)
                    TextButton.icon(
                      icon: _analyzing
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.auto_awesome_outlined),
                      label: const Text('Авто BPM'),
                      onPressed: _analyzing
                          ? null
                          : () async {
                              setState(() {
                                _analyzing = true;
                                _tempoMessage = null;
                              });
                              try {
                                final tempo = await widget.analyzeTempo!();
                                if (!mounted) return;
                                if (tempo == null) {
                                  setState(
                                    () => _tempoMessage = 'Не удалось уверенно определить темп. Нажмите в долю.',
                                  );
                                } else {
                                  final bpm = (tempo['bpm'] as num)
                                      .round()
                                      .clamp(
                                        MetronomeController.minBpm,
                                        MetronomeController.maxBpm,
                                      );
                                  _setBpm(bpm);
                                  widget.onTempoDetected?.call(tempo);
                                  setState(
                                    () => _tempoMessage =
                                        tempo['uncertain'] == true
                                        ? 'Примерно $bpm BPM — проверьте на слух.'
                                        : 'Определено $bpm BPM — проверьте на слух.',
                                  );
                                }
                              } catch (_) {
                                if (mounted) {
                                  setState(
                                    () => _tempoMessage =
                                        'Не удалось проанализировать запись.',
                                  );
                                }
                              } finally {
                                if (mounted) setState(() => _analyzing = false);
                              }
                            },
                    ),
                  if (_tempoMessage != null)
                    Text(_tempoMessage!, textAlign: TextAlign.center),
                  const SizedBox(height: 6),
                  Text(
                    'Нажмите на долю, чтобы включить её или оставить тишину.',
                    style: Theme.of(context).textTheme.bodySmall,
                    textAlign: TextAlign.center,
                  ),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const Text('Долей'),
                      IconButton(
                        tooltip: 'Уменьшить число долей',
                        onPressed: _controller.beats > 1
                            ? () => _controller.setBeats(_controller.beats - 1)
                            : null,
                        icon: const Icon(Icons.remove),
                      ),
                      Text('${_controller.beats}'),
                      IconButton(
                        tooltip: 'Увеличить число долей',
                        onPressed: _controller.beats < 12
                            ? () => _controller.setBeats(_controller.beats + 1)
                            : null,
                        icon: const Icon(Icons.add),
                      ),
                    ],
                  ),
                  Row(
                    children: [
                      IconButton(
                        tooltip: 'Медленнее на 1 BPM',
                        onPressed: _controller.bpm > MetronomeController.minBpm
                            ? () => _setBpm(_controller.bpm - 1)
                            : null,
                        icon: const Icon(Icons.remove),
                      ),
                      Expanded(
                        child: Slider(
                          min: MetronomeController.minBpm.toDouble(),
                          max: MetronomeController.maxBpm.toDouble(),
                          divisions:
                              MetronomeController.maxBpm -
                              MetronomeController.minBpm,
                          value: _controller.bpm.toDouble(),
                          label: '${_controller.bpm} BPM',
                          onChanged: (value) => _setBpm(value.round()),
                        ),
                      ),
                      IconButton(
                        tooltip: 'Быстрее на 1 BPM',
                        onPressed: _controller.bpm < MetronomeController.maxBpm
                            ? () => _setBpm(_controller.bpm + 1)
                            : null,
                        icon: const Icon(Icons.add),
                      ),
                    ],
                  ),
                  if (_controller.isTeacher)
                    GardenSelect<String>(
                      initialValue: _controller.pattern,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'Звук и ритм',
                      ),
                      items: [
                        for (final pattern in metronomePatterns)
                          DropdownMenuItem(
                            value: pattern.id,
                            child: Text(
                              pattern.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      onChanged: (value) {
                        if (value != null) _controller.setPattern(value);
                      },
                    ),
                  Row(
                    children: [
                      const Icon(Icons.volume_up_outlined),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Slider(
                          value: _controller.volume,
                          label:
                              'Громкость ${(_controller.volume * 100).round()}%',
                          onChanged: _controller.setVolume,
                        ),
                      ),
                    ],
                  ),
                  SwitchListTile.adaptive(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Акцент на первую долю'),
                    value: _controller.accent,
                    onChanged: _controller.setAccent,
                  ),
                ],
                if (_controller.error != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      _controller.error!,
                      style: TextStyle(color: colors.error),
                    ),
                  ),
                FilledButton.icon(
                  onPressed: _controller.isStarting
                      ? null
                      : () {
                          if (linked) {
                            widget.onToggleLinked?.call();
                            setState(() {});
                            return;
                          }
                          if (_controller.isRunning) {
                            unawaited(_controller.stop());
                          } else {
                            unawaited(_controller.start());
                          }
                        },
                  icon: Icon(enabled ? Icons.stop : Icons.play_arrow),
                  label: Text(
                    _controller.isStarting
                        ? 'Подготовка…'
                        : enabled
                        ? 'Остановить'
                        : 'Включить метроном',
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  linked
                      ? (enabled && !_controller.isRunning
                            ? 'Ждёт запуска записи. Пауза и перемотка синхронизируются с плеером.'
                            : 'Следует за записью, даже когда панель закрыта.')
                      : 'Продолжает звучать при закрытии панели и в фоне. Остановить можно здесь или в уведомлении Android.',
                  style: Theme.of(context).textTheme.bodySmall,
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      );
    },
  );
}
