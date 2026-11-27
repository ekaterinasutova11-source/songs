import 'package:flutter/material.dart';

import 'data.dart';
import 'player.dart';
import 'lyrics.dart';
import 'timed_lyrics.dart';

const impulseHint =
    'Одно существительное или словосочетание — максимум два слова. С каким ощущением ты поёшь?';

class ImpulseEditor extends StatefulWidget {
  const ImpulseEditor({super.key, required this.initial, required this.save});
  final String initial;
  final Future<void> Function(String) save;
  @override
  State<ImpulseEditor> createState() => _ImpulseEditorState();
}

class _ImpulseEditorState extends State<ImpulseEditor> {
  late final controller = TextEditingController(text: widget.initial);
  bool busy = false;
  String? error;
  Future<void> submit() async {
    if (busy) return;
    final value = controller.text.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (value.isEmpty || value.split(' ').length > 2) {
      setState(
        () => error = 'Впиши одно существительное или максимум два слова.',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.save(value);
      if (mounted) Navigator.pop(context, true);
    } catch (_) {
      if (mounted) {
        setState(() {
          busy = false;
          error =
              'Не удалось сохранить. Проверь соединение и попробуй ещё раз.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Импульс'),
    scrollable: true,
    content: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text(impulseHint),
        const SizedBox(height: 12),
        TextField(
          controller: controller,
          enabled: !busy,
          autofocus: true,
          maxLength: 40,
          decoration: InputDecoration(
            labelText: 'Импульс',
            hintText: 'Например: нежность',
            errorText: error,
            errorMaxLines: 3,
          ),
          onSubmitted: (_) => submit(),
        ),
      ],
    ),
    actions: [
      TextButton(
        onPressed: busy ? null : () => Navigator.pop(context),
        child: const Text('Отмена'),
      ),
      FilledButton(
        onPressed: busy ? null : submit,
        child: Text(busy ? 'Сохраняем…' : 'Сохранить'),
      ),
    ],
  );
  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }
}

class SongReadingPane extends StatefulWidget {
  const SongReadingPane({
    super.key,
    required this.song,
    required this.text,
    required this.onSeek,
    this.style,
    this.player,
  });
  final PlayerController? player;
  final Song song;
  final String? text;
  final TextStyle? style;
  final void Function(AudioVariant, double) onSeek;
  @override
  State<SongReadingPane> createState() => _SongReadingPaneState();
}

class _SongReadingPaneState extends State<SongReadingPane> {
  String mode = 'original';
  Widget pane(String title, Widget child) => Card(
    child: Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(title, style: Theme.of(context).textTheme.labelMedium),
          const SizedBox(height: 12),
          child,
        ],
      ),
    ),
  );
  @override
  Widget build(BuildContext context) {
    final translation = widget.song.meta['translation']?.toString() ?? '';
    final original = widget.text == null
        ? null
        : pane(
            translation.trim().isEmpty ? 'Текст песни' : 'Оригинал',
            TimedLyrics(
              text: widget.text!,
              song: widget.song,
              trackName: widget.player?.playingSongKey == widget.song.key
                  ? widget.player?.sourceFileName
                  : null,
              compatibleSourceTrack:
                  widget.player?.playingSongKey == widget.song.key
                  ? widget.player?.compatibleTimingSource
                  : null,
              position: widget.player?.playingSongKey == widget.song.key
                  ? widget.player?.position
                  : null,
              style: widget.style,
              onSeek: widget.onSeek,
            ),
          );
    final translated = translation.trim().isEmpty
        ? null
        : pane('Перевод', FormattedLyrics(translation, style: widget.style));
    final selected = original == null
        ? 'translation'
        : translated == null
        ? 'original'
        : mode;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (original != null && translated != null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Wrap(
              alignment: WrapAlignment.center,
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final entry in {
                  'original': 'Оригинал',
                  'translation': 'Перевод',
                  'both': 'Рядом',
                }.entries)
                  ChoiceChip(
                    label: Text(entry.value),
                    selected: selected == entry.key,
                    onSelected: (_) => setState(() => mode = entry.key),
                  ),
              ],
            ),
          ),
        if (selected == 'both')
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: original!),
              const SizedBox(width: 4),
              Expanded(child: translated!),
            ],
          )
        else if (selected == 'original' && original != null)
          original
        else
          ?translated,
      ],
    );
  }
}
