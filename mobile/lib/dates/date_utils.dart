import 'package:ollinone_calendar/api/calendar_api.dart';

const List<String> monthNames = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const List<String> shortMonthNames = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const List<String> weekdayShortNames = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
];

const List<String> weekdayNarrowNames = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

DateTime dateOnly(DateTime d) => DateTime(d.year, d.month, d.day);

bool isSameDay(DateTime a, DateTime b) =>
    a.year == b.year && a.month == b.month && a.day == b.day;

int daysInMonth(int year, int month) => DateTime(year, month + 1, 0).day;

/// Returns 42 dates (6 weeks, Monday-first) for a month grid.
List<DateTime> monthGridDays(int year, int month) {
  final first = DateTime(year, month, 1);
  final offset = first.weekday - DateTime.monday;
  final start = first.subtract(Duration(days: offset));
  return List.generate(42, (i) => DateTime(start.year, start.month, start.day + i));
}

DateTime startOfWeek(DateTime date) {
  final d = dateOnly(date);
  return d.subtract(Duration(days: d.weekday - DateTime.monday));
}

String formatYmd(DateTime d) {
  final m = d.month.toString().padLeft(2, '0');
  final day = d.day.toString().padLeft(2, '0');
  return '${d.year}-$m-$day';
}

String formatHm(DateTime dt) {
  final h = dt.hour.toString().padLeft(2, '0');
  final m = dt.minute.toString().padLeft(2, '0');
  return '$h:$m';
}

String formatOccurrenceTimeLabel(CalendarOccurrence o) {
  if (o.allDay) return 'All day';
  final s = o.startDateTime?.toLocal();
  final e = o.endDateTime?.toLocal();
  if (s == null || e == null) return '';
  return '${formatHm(s)}–${formatHm(e)}';
}

/// Checks whether [o] falls on [day] (using local date for timed, YYYY-MM-DD for all-day).
bool occurrenceFallsOnDay(CalendarOccurrence o, DateTime day) {
  final target = dateOnly(day);
  if (o.allDay) {
    final s = DateTime.tryParse(o.start);
    final e = DateTime.tryParse(o.end);
    if (s == null || e == null) return false;
    final startD = dateOnly(s);
    final endD = dateOnly(e);
    return !target.isBefore(startD) && target.isBefore(endD);
  }
  final s = o.startDateTime?.toLocal();
  final e = o.endDateTime?.toLocal();
  if (s == null || e == null) return false;
  final dayStart = target;
  final dayEnd = DateTime(target.year, target.month, target.day + 1);
  return s.isBefore(dayEnd) && e.isAfter(dayStart);
}
