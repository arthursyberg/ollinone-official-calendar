import 'package:flutter_test/flutter_test.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/cache/read_cache.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('ReadCache persists and hydrates me, calendars, occurrences, and tasks', () async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final cache = ReadCache(prefs);

    expect(cache.read(cacheKey: 'user-ana'), isNull);

    const me = MeProfile(
      sub: 'user-ana',
      username: 'ana',
      timeZone: 'America/New_York',
    );
    const calendars = [
      CalendarInfo(
        id: 'cal-1',
        name: 'Family',
        colorHex: '#3d56d6',
        description: 'Household',
        isDefault: true,
        hidden: false,
        role: 'owner',
        owner: CalendarPerson(sub: 'user-ana', username: 'ana'),
      ),
    ];
    const occurrences = [
      CalendarOccurrence(
        eventId: 'evt-1',
        calendarId: 'cal-1',
        title: 'Dinner',
        allDay: false,
        start: '2026-12-25T18:00:00.000Z',
        end: '2026-12-25T19:00:00.000Z',
        timeZone: 'America/New_York',
        endTimeZone: 'America/New_York',
        location: 'Home',
        showAs: 'busy',
        visibility: 'default',
        kind: 'event',
      ),
    ];
    const tasks = [
      CalendarTask(
        id: 'task-1',
        title: 'Buy milk',
        notes: 'Whole milk',
        dueDate: '2026-12-25',
        dueTime: '09:00',
        completed: false,
        completedAt: null,
      ),
    ];

    await cache.write(
      cacheKey: 'user-ana',
      snapshot: const ReadCacheSnapshot(
        me: me,
        calendars: calendars,
        occurrences: occurrences,
        tasks: tasks,
      ),
    );

    final snapshot = cache.read(cacheKey: 'user-ana');
    expect(snapshot, isNotNull);
    expect(snapshot!.me?.timeZone, 'America/New_York');
    expect(snapshot.calendars, hasLength(1));
    expect(snapshot.calendars.first.name, 'Family');
    expect(snapshot.occurrences, hasLength(1));
    expect(snapshot.occurrences.first.title, 'Dinner');
    expect(snapshot.tasks, hasLength(1));
    expect(snapshot.tasks.first.title, 'Buy milk');
    expect(snapshot.tasks.first.dueDate, '2026-12-25');

    // Separate user has separate cache
    expect(cache.read(cacheKey: 'user-ben'), isNull);

    await cache.clear(cacheKey: 'user-ana');
    expect(cache.read(cacheKey: 'user-ana'), isNull);
  });
}
