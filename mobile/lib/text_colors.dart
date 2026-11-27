import 'package:flutter/material.dart';

const textColorChoices = <String, String>{
  'Красный': '#c62828',
  'Оранжевый': '#d84315',
  'Золотой': '#996600',
  'Зелёный': '#2e7d32',
  'Бирюзовый': '#00796b',
  'Голубой': '#0277bd',
  'Синий': '#1565c0',
  'Индиго': '#3949ab',
  'Фиолетовый': '#7b1fa2',
  'Розовый': '#ad1457',
  'Коричневый': '#795548',
  'Серый': '#616161',
};
const markerColorChoices = <String, String>{
  'Жёлтый': '#fff176',
  'Персиковый': '#ffcc80',
  'Лимонный': '#e6ee9c',
  'Зелёный': '#a5d6a7',
  'Мятный': '#80cbc4',
  'Голубой': '#90caf9',
  'Синий': '#b3c5ff',
  'Сиреневый': '#ce93d8',
  'Розовый': '#f8bbd0',
  'Коралловый': '#ffab91',
  'Лаймовый': '#c5e1a5',
  'Лавандовый': '#d1c4e9',
};
Color hexColor(String hex) =>
    Color(0xff000000 | int.parse(hex.substring(1), radix: 16));
double textContrast(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return ((x > y ? x : y) + .05) / ((x < y ? x : y) + .05);
}

Color readableTextColor(Color ink, Color background) {
  if (textContrast(ink, background) >= 4.5) return ink;
  final target =
      textContrast(Colors.black, background) >
          textContrast(Colors.white, background)
      ? Colors.black
      : Colors.white;
  var low = 0.0, high = 1.0;
  var result = target;
  for (var i = 0; i < 16; i++) {
    final amount = (low + high) / 2;
    final color = Color.lerp(ink, target, amount)!;
    if (textContrast(color, background) >= 4.5) {
      high = amount;
      result = color;
    } else {
      low = amount;
    }
  }
  return result;
}
