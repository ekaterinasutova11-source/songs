import 'package:flutter/material.dart';

/// One field/menu treatment for fonts, tracks, spaces and practice settings.
/// Labels never inherit the song's large line-height inside a compact control.
class GardenSelect<T> extends StatelessWidget {
  const GardenSelect({
    super.key,
    required this.items,
    required this.onChanged,
    this.initialValue,
    this.decoration = const InputDecoration(),
    this.selectedItemBuilder,
    this.menuMaxHeight,
    this.isExpanded = true,
  });
  final T? initialValue;
  final List<DropdownMenuItem<T>> items;
  final ValueChanged<T?>? onChanged;
  final InputDecoration decoration;
  final DropdownButtonBuilder? selectedItemBuilder;
  final double? menuMaxHeight;
  final bool isExpanded;
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    const style = TextStyle(fontSize: 16, height: 1.2);
    final extent =
        Theme.of(context).iconButtonTheme.style?.minimumSize
            ?.resolve({})
            ?.height ??
        48.0;
    return Theme(
      data: Theme.of(context).copyWith(focusColor: Colors.transparent),
      child: DropdownButtonFormField<T>(
        initialValue: initialValue,
        isExpanded: isExpanded,
        isDense: true,
        itemHeight: null,
        menuMaxHeight:
            menuMaxHeight ??
            (MediaQuery.sizeOf(context).height * .6).clamp(96, 520),
        borderRadius: BorderRadius.circular(16),
        dropdownColor: colors.surface,
        elevation: 3,
        icon: Icon(
          Icons.keyboard_arrow_down_rounded,
          color: colors.onSurfaceVariant,
        ),
        style: style.copyWith(color: colors.onSurface),
        decoration: decoration,
        selectedItemBuilder:
            selectedItemBuilder ??
            (_) => [
              for (final item in items)
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: item.child is Text
                      ? Text(
                          (item.child as Text).data ?? '',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: style,
                        )
                      : item.child,
                ),
            ],
        items: [
          for (final item in items)
            DropdownMenuItem<T>(
              value: item.value,
              enabled: item.enabled,
              onTap: item.onTap,
              child: ConstrainedBox(
                constraints: BoxConstraints(minHeight: extent + 8),
                child: Container(
                  key: ValueKey('garden-menu-item-${item.value}'),
                  margin: const EdgeInsets.symmetric(vertical: 4),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color: item.value == initialValue
                        ? colors.primaryContainer.withValues(alpha: .55)
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: item.value == initialValue
                          ? colors.primary.withValues(alpha: .35)
                          : Colors.transparent,
                    ),
                  ),
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: item.child,
                  ),
                ),
              ),
            ),
        ],
        onChanged: onChanged,
      ),
    );
  }
}
