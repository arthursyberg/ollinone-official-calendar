import 'dart:convert';

import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:shared_preferences/shared_preferences.dart';

class ReadCacheSnapshot {
  const ReadCacheSnapshot({
    required this.calendars,
    required this.occurrences,
    required this.tasks,
    this.me,
    this.updatedAt,
  });

  final MeProfile? me;
  final List<CalendarInfo> calendars;
  final List<CalendarOccurrence> occurrences;
  final List<CalendarTask> tasks;
  final DateTime? updatedAt;
}

/// Local read-only cache of the paired user's calendars, occurrences, and tasks
/// stored in SharedPreferences for instant cold-start hydration and offline reading.
class ReadCache {
  ReadCache(this._prefs);

  static const String _keyPrefix = 'calendar.cache.v1.';

  final SharedPreferences _prefs;

  String _keyFor(String cacheKey) => '$_keyPrefix$cacheKey';

  ReadCacheSnapshot? read({required String cacheKey}) {
    final raw = _prefs.getString(_keyFor(cacheKey));
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      final meJson = decoded['me'] as Map<String, dynamic>?;
      final calList = decoded['calendars'] as List<dynamic>? ?? const [];
      final occList = decoded['occurrences'] as List<dynamic>? ?? const [];
      final taskList = decoded['tasks'] as List<dynamic>? ?? const [];
      final updatedAtRaw = decoded['updatedAt'] as String?;

      return ReadCacheSnapshot(
        me: meJson != null ? MeProfile.fromJson(meJson) : null,
        calendars: calList
            .map((e) => CalendarInfo.fromJson(e as Map<String, dynamic>))
            .toList(),
        occurrences: occList
            .map((e) => CalendarOccurrence.fromJson(e as Map<String, dynamic>))
            .toList(),
        tasks: taskList
            .map((e) => CalendarTask.fromJson(e as Map<String, dynamic>))
            .toList(),
        updatedAt: updatedAtRaw != null ? DateTime.tryParse(updatedAtRaw) : null,
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> write({
    required String cacheKey,
    required ReadCacheSnapshot snapshot,
  }) async {
    final payload = {
      if (snapshot.me != null) 'me': snapshot.me!.toJson(),
      'calendars': snapshot.calendars.map((c) => c.toJson()).toList(),
      'occurrences': snapshot.occurrences.map((o) => o.toJson()).toList(),
      'tasks': snapshot.tasks.map((t) => t.toJson()).toList(),
      'updatedAt': (snapshot.updatedAt ?? DateTime.now()).toUtc().toIso8601String(),
    };
    await _prefs.setString(_keyFor(cacheKey), jsonEncode(payload));
  }

  Future<void> clear({required String cacheKey}) async {
    await _prefs.remove(_keyFor(cacheKey));
  }
}
