import 'dart:convert';
import 'dart:ui';

import 'package:http/http.dart' as http;
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

class CalendarApiException implements Exception {
  CalendarApiException(this.message, {this.statusCode});

  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

class CalendarPerson {
  const CalendarPerson({required this.sub, required this.username});

  final String sub;
  final String username;

  factory CalendarPerson.fromJson(Map<String, dynamic> json) {
    return CalendarPerson(
      sub: json['sub'] as String? ?? '',
      username: json['username'] as String? ?? '',
    );
  }

  Map<String, dynamic> toJson() => {'sub': sub, 'username': username};
}

class MeProfile {
  const MeProfile({
    required this.sub,
    required this.username,
    required this.timeZone,
  });

  final String sub;
  final String username;
  final String timeZone;

  factory MeProfile.fromJson(Map<String, dynamic> json) {
    return MeProfile(
      sub: json['sub'] as String? ?? '',
      username: json['username'] as String? ?? '',
      timeZone: json['timeZone'] as String? ?? 'UTC',
    );
  }

  Map<String, dynamic> toJson() => {
        'sub': sub,
        'username': username,
        'timeZone': timeZone,
      };
}

class CalendarInfo {
  const CalendarInfo({
    required this.id,
    required this.name,
    required this.colorHex,
    required this.description,
    required this.isDefault,
    required this.hidden,
    required this.role,
    this.owner,
  });

  final String id;
  final String name;
  final String colorHex;
  final String description;
  final bool isDefault;
  final bool hidden;
  final String role;
  final CalendarPerson? owner;

  Color get color => parseHexColor(colorHex);

  CalendarInfo copyWith({bool? hidden, String? colorHex, String? name}) {
    return CalendarInfo(
      id: id,
      name: name ?? this.name,
      colorHex: colorHex ?? this.colorHex,
      description: description,
      isDefault: isDefault,
      hidden: hidden ?? this.hidden,
      role: role,
      owner: owner,
    );
  }

  factory CalendarInfo.fromJson(Map<String, dynamic> json) {
    final ownerJson = json['owner'] as Map<String, dynamic>?;
    return CalendarInfo(
      id: json['id'] as String,
      name: json['name'] as String? ?? '',
      colorHex: json['color'] as String? ?? '#3d56d6',
      description: json['description'] as String? ?? '',
      isDefault: json['isDefault'] as bool? ?? false,
      hidden: json['hidden'] as bool? ?? false,
      role: json['role'] as String? ?? 'viewer',
      owner: ownerJson != null ? CalendarPerson.fromJson(ownerJson) : null,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'color': colorHex,
        'description': description,
        'isDefault': isDefault,
        'hidden': hidden,
        'role': role,
        if (owner != null) 'owner': owner!.toJson(),
      };
}

class CalendarOccurrence {
  const CalendarOccurrence({
    required this.eventId,
    required this.calendarId,
    required this.title,
    required this.allDay,
    required this.start,
    required this.end,
    required this.timeZone,
    required this.endTimeZone,
    required this.location,
    required this.showAs,
    required this.visibility,
    required this.kind,
    this.originalStart,
    this.busyOnly = false,
  });

  final String eventId;
  final String calendarId;
  final String title;
  final bool allDay;
  final String start;
  final String end;
  final String timeZone;
  final String endTimeZone;
  final String location;
  final String showAs;
  final String visibility;
  final String kind;
  final String? originalStart;
  final bool busyOnly;

  String get occurrenceKey =>
      originalStart != null ? '$eventId@$originalStart' : eventId;

  DateTime? get startDateTime => DateTime.tryParse(start);
  DateTime? get endDateTime => DateTime.tryParse(end);

  factory CalendarOccurrence.fromJson(Map<String, dynamic> json) {
    return CalendarOccurrence(
      eventId: json['eventId'] as String? ?? '',
      calendarId: json['calendarId'] as String? ?? '',
      title: json['title'] as String? ?? '',
      allDay: json['allDay'] as bool? ?? false,
      start: json['start'] as String? ?? '',
      end: json['end'] as String? ?? '',
      timeZone: json['timeZone'] as String? ?? 'UTC',
      endTimeZone: json['endTimeZone'] as String? ?? 'UTC',
      location: json['location'] as String? ?? '',
      showAs: json['showAs'] as String? ?? 'busy',
      visibility: json['visibility'] as String? ?? 'default',
      kind: json['kind'] as String? ?? 'event',
      originalStart: json['originalStart'] as String?,
      busyOnly: json['busyOnly'] as bool? ?? false,
    );
  }

  Map<String, dynamic> toJson() => {
        'eventId': eventId,
        'calendarId': calendarId,
        'title': title,
        'allDay': allDay,
        'start': start,
        'end': end,
        'timeZone': timeZone,
        'endTimeZone': endTimeZone,
        'location': location,
        'showAs': showAs,
        'visibility': visibility,
        'kind': kind,
        if (originalStart != null) 'originalStart': originalStart,
        'busyOnly': busyOnly,
      };
}

enum EventScope {
  thisOnly('this'),
  following('following'),
  all('all');

  const EventScope(this.apiValue);
  final String apiValue;
}

class GuestPermissions {
  const GuestPermissions({
    this.seeGuests = true,
    this.invite = true,
    this.modify = false,
  });

  final bool seeGuests;
  final bool invite;
  final bool modify;

  factory GuestPermissions.fromJson(Map<String, dynamic> json) {
    return GuestPermissions(
      seeGuests: json['seeGuests'] as bool? ?? true,
      invite: json['invite'] as bool? ?? true,
      modify: json['modify'] as bool? ?? false,
    );
  }
}

class EventGuest {
  const EventGuest({
    required this.sub,
    required this.username,
    required this.response,
    this.message,
  });

  final String sub;
  final String username;
  final String response;
  final String? message;

  factory EventGuest.fromJson(Map<String, dynamic> json) {
    return EventGuest(
      sub: json['sub'] as String? ?? '',
      username: json['username'] as String? ?? '',
      response: json['response'] as String? ?? 'needsAction',
      message: json['message'] as String?,
    );
  }
}

class EventInvitation {
  const EventInvitation({required this.response, required this.hidden});

  final String response;
  final bool hidden;

  factory EventInvitation.fromJson(Map<String, dynamic> json) {
    return EventInvitation(
      response: json['response'] as String? ?? 'needsAction',
      hidden: json['hidden'] as bool? ?? false,
    );
  }
}

class CalendarEvent {
  const CalendarEvent({
    required this.id,
    required this.calendarId,
    required this.title,
    required this.allDay,
    required this.start,
    required this.end,
    required this.timeZone,
    required this.endTimeZone,
    required this.location,
    required this.description,
    required this.showAs,
    required this.visibility,
    required this.kind,
    this.rrule,
    this.originalStart,
    this.declineMessage,
    this.organizer,
    this.guestPermissions = const GuestPermissions(),
    this.guests = const [],
    this.invitation,
  });

  final String id;
  final String calendarId;
  final String title;
  final bool allDay;
  final String start;
  final String end;
  final String timeZone;
  final String endTimeZone;
  final String location;
  final String description;
  final String showAs;
  final String visibility;
  final String kind;
  final String? rrule;
  final String? originalStart;
  final String? declineMessage;
  final CalendarPerson? organizer;
  final GuestPermissions guestPermissions;
  final List<EventGuest> guests;
  final EventInvitation? invitation;

  bool get isRepeating => rrule != null && rrule!.isNotEmpty;

  factory CalendarEvent.fromJson(Map<String, dynamic> json) {
    final orgJson = json['organizer'] as Map<String, dynamic>?;
    final permsJson = json['guestPermissions'] as Map<String, dynamic>?;
    final invJson = json['invitation'] as Map<String, dynamic>?;
    final guestsJson = json['guests'] as List<dynamic>? ?? const [];
    return CalendarEvent(
      id: json['id'] as String? ?? '',
      calendarId: json['calendarId'] as String? ?? '',
      title: json['title'] as String? ?? '',
      allDay: json['allDay'] as bool? ?? false,
      start: json['start'] as String? ?? '',
      end: json['end'] as String? ?? '',
      timeZone: json['timeZone'] as String? ?? 'UTC',
      endTimeZone: json['endTimeZone'] as String? ?? 'UTC',
      location: json['location'] as String? ?? '',
      description: json['description'] as String? ?? '',
      showAs: json['showAs'] as String? ?? 'busy',
      visibility: json['visibility'] as String? ?? 'default',
      kind: json['kind'] as String? ?? 'event',
      rrule: json['rrule'] as String?,
      originalStart: json['originalStart'] as String?,
      declineMessage: json['declineMessage'] as String?,
      organizer: orgJson != null ? CalendarPerson.fromJson(orgJson) : null,
      guestPermissions: permsJson != null
          ? GuestPermissions.fromJson(permsJson)
          : const GuestPermissions(),
      guests: guestsJson
          .map((g) => EventGuest.fromJson(g as Map<String, dynamic>))
          .toList(),
      invitation: invJson != null ? EventInvitation.fromJson(invJson) : null,
    );
  }
}

class EventInput {
  const EventInput({
    this.calendarId,
    this.title,
    this.allDay,
    this.start,
    this.end,
    this.timeZone,
    this.endTimeZone,
    this.location,
    this.description,
    this.showAs,
    this.visibility,
    this.kind,
    this.declineMessage,
    this.rrule,
    this.clearRrule = false,
    this.guests,
  });

  final String? calendarId;
  final String? title;
  final bool? allDay;
  final String? start;
  final String? end;
  final String? timeZone;
  final String? endTimeZone;
  final String? location;
  final String? description;
  final String? showAs;
  final String? visibility;
  final String? kind;
  final String? declineMessage;
  final String? rrule;
  final bool clearRrule;
  final List<String>? guests;

  Map<String, dynamic> toJson() {
    return {
      if (calendarId != null) 'calendarId': calendarId,
      if (title != null) 'title': title,
      if (allDay != null) 'allDay': allDay,
      if (start != null) 'start': start,
      if (end != null) 'end': end,
      if (timeZone != null) 'timeZone': timeZone,
      if (endTimeZone != null) 'endTimeZone': endTimeZone,
      if (location != null) 'location': location,
      if (description != null) 'description': description,
      if (showAs != null) 'showAs': showAs,
      if (visibility != null) 'visibility': visibility,
      if (kind != null) 'kind': kind,
      if (declineMessage != null) 'declineMessage': declineMessage,
      if (clearRrule) 'rrule': null else if (rrule != null) 'rrule': rrule,
      if (guests != null) 'guests': guests,
    };
  }
}

class QuickAddGuest {
  const QuickAddGuest({required this.name, this.sub, this.username});

  final String name;
  final String? sub;
  final String? username;

  factory QuickAddGuest.fromJson(Map<String, dynamic> json) {
    return QuickAddGuest(
      name: json['name'] as String? ?? '',
      sub: json['sub'] as String?,
      username: json['username'] as String?,
    );
  }
}

class QuickAddDraft {
  const QuickAddDraft({
    required this.title,
    required this.allDay,
    required this.start,
    required this.end,
    required this.timeZone,
    required this.endTimeZone,
    required this.location,
    this.rrule,
    this.guests = const [],
  });

  final String title;
  final bool allDay;
  final String start;
  final String end;
  final String timeZone;
  final String endTimeZone;
  final String location;
  final String? rrule;
  final List<QuickAddGuest> guests;

  factory QuickAddDraft.fromJson(Map<String, dynamic> json) {
    final guestsJson = json['guests'] as List<dynamic>? ?? const [];
    return QuickAddDraft(
      title: json['title'] as String? ?? '',
      allDay: json['allDay'] as bool? ?? false,
      start: json['start'] as String? ?? '',
      end: json['end'] as String? ?? '',
      timeZone: json['timeZone'] as String? ?? 'UTC',
      endTimeZone: json['endTimeZone'] as String? ?? 'UTC',
      location: json['location'] as String? ?? '',
      rrule: json['rrule'] as String?,
      guests: guestsJson
          .map((g) => QuickAddGuest.fromJson(g as Map<String, dynamic>))
          .toList(),
    );
  }
}

class CalendarTask {
  const CalendarTask({
    required this.id,
    required this.title,
    required this.notes,
    this.dueDate,
    this.dueTime,
    required this.completed,
    this.completedAt,
  });

  final String id;
  final String title;
  final String notes;
  final String? dueDate;
  final String? dueTime;
  final bool completed;
  final String? completedAt;

  CalendarTask copyWith({
    String? title,
    String? notes,
    String? dueDate,
    String? dueTime,
    bool? completed,
    String? completedAt,
  }) {
    return CalendarTask(
      id: id,
      title: title ?? this.title,
      notes: notes ?? this.notes,
      dueDate: dueDate ?? this.dueDate,
      dueTime: dueTime ?? this.dueTime,
      completed: completed ?? this.completed,
      completedAt: completedAt ?? this.completedAt,
    );
  }

  factory CalendarTask.fromJson(Map<String, dynamic> json) {
    return CalendarTask(
      id: json['id'] as String? ?? '',
      title: json['title'] as String? ?? '',
      notes: json['notes'] as String? ?? '',
      dueDate: json['dueDate'] as String?,
      dueTime: json['dueTime'] as String?,
      completed: json['completed'] as bool? ?? false,
      completedAt: json['completedAt'] as String?,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'notes': notes,
        'dueDate': dueDate,
        'dueTime': dueTime,
        'completed': completed,
        'completedAt': completedAt,
      };
}

Color parseHexColor(String hex) {
  final clean = hex.trim().replaceFirst('#', '');
  if (clean.length == 6) {
    final value = int.tryParse('FF$clean', radix: 16);
    if (value != null) return Color(value);
  }
  if (clean.length == 8) {
    final value = int.tryParse(clean, radix: 16);
    if (value != null) return Color(value);
  }
  return const Color(0xFF3D56D6);
}

class CalendarApiClient {
  CalendarApiClient({
    required this.httpClient,
    required this.oidcClient,
    required this.tokenStore,
    this.onSessionRefreshed,
  });

  final http.Client httpClient;
  final OidcClient oidcClient;
  final TokenStore tokenStore;
  final void Function(PairingSession session)? onSessionRefreshed;

  Future<MeProfile> getMe() async {
    final data = await _requestJson('GET', '/api/me');
    return MeProfile.fromJson(data);
  }

  Future<List<CalendarInfo>> listCalendars() async {
    final data = await _requestJson('GET', '/api/calendars');
    final list = data['calendars'] as List<dynamic>? ?? const [];
    return list
        .map((item) => CalendarInfo.fromJson(item as Map<String, dynamic>))
        .toList();
  }

  Future<CalendarInfo> setCalendarHidden(String calendarId, bool hidden) async {
    final encodedId = Uri.encodeComponent(calendarId);
    final data = await _requestJson(
      'PATCH',
      '/api/calendars/$encodedId',
      body: {'hidden': hidden},
    );
    return CalendarInfo.fromJson(data);
  }

  Future<List<CalendarOccurrence>> listOccurrences({
    required DateTime start,
    required DateTime end,
    required String timeZone,
  }) async {
    final data = await _requestJson(
      'GET',
      '/api/occurrences',
      query: {
        'start': start.toUtc().toIso8601String(),
        'end': end.toUtc().toIso8601String(),
        'timeZone': timeZone,
      },
    );
    final list = data['occurrences'] as List<dynamic>? ?? const [];
    return list
        .map(
          (item) => CalendarOccurrence.fromJson(item as Map<String, dynamic>),
        )
        .toList();
  }

  Future<CalendarEvent> getEvent(String eventId, {String? occurrence}) async {
    final encodedId = Uri.encodeComponent(eventId);
    final data = await _requestJson(
      'GET',
      '/api/events/$encodedId',
      query: occurrence != null ? {'occurrence': occurrence} : null,
    );
    return CalendarEvent.fromJson(data);
  }

  Future<CalendarEvent> createEvent(EventInput input) async {
    final data = await _requestJson(
      'POST',
      '/api/events',
      body: input.toJson(),
    );
    return CalendarEvent.fromJson(data);
  }

  Future<CalendarEvent> updateEvent(
    String eventId,
    EventInput input, {
    String? occurrence,
    EventScope? scope,
  }) async {
    final encodedId = Uri.encodeComponent(eventId);
    final query = <String, String>{};
    if (occurrence != null && scope != null) {
      query['occurrence'] = occurrence;
      query['scope'] = scope.apiValue;
    }
    final data = await _requestJson(
      'PATCH',
      '/api/events/$encodedId',
      query: query.isEmpty ? null : query,
      body: input.toJson(),
    );
    return CalendarEvent.fromJson(data);
  }

  Future<void> deleteEvent(
    String eventId, {
    String? occurrence,
    EventScope? scope,
  }) async {
    final encodedId = Uri.encodeComponent(eventId);
    final query = <String, String>{};
    if (occurrence != null && scope != null) {
      query['occurrence'] = occurrence;
      query['scope'] = scope.apiValue;
    }
    await _requestJson(
      'DELETE',
      '/api/events/$encodedId',
      query: query.isEmpty ? null : query,
    );
  }

  Future<QuickAddDraft> quickAdd(String text) async {
    final data = await _requestJson(
      'POST',
      '/api/quick-add',
      body: {'text': text},
    );
    return QuickAddDraft.fromJson(data);
  }

  Future<EventGuest> inviteGuest(String eventId, String username) async {
    final encodedId = Uri.encodeComponent(eventId);
    final data = await _requestJson(
      'POST',
      '/api/events/$encodedId/guests',
      body: {'username': username},
    );
    return EventGuest.fromJson(data);
  }

  Future<void> uninviteGuest(String eventId, String sub) async {
    final encodedId = Uri.encodeComponent(eventId);
    final encodedSub = Uri.encodeComponent(sub);
    await _requestJson('DELETE', '/api/events/$encodedId/guests/$encodedSub');
  }

  Future<EventInvitation> respondToInvitation(
    String eventId, {
    String? response,
    bool? hidden,
  }) async {
    final encodedId = Uri.encodeComponent(eventId);
    final data = await _requestJson(
      'PATCH',
      '/api/events/$encodedId/invitation',
      body: {
        'response': ?response,
        'hidden': ?hidden,
      },
    );
    return EventInvitation.fromJson(data);
  }

  Future<List<CalendarPerson>> searchPeople(String query) async {
    final data = await _requestJson(
      'GET',
      '/api/people',
      query: {'q': query},
    );
    final list = data['people'] as List<dynamic>? ?? const [];
    return list
        .map((item) => CalendarPerson.fromJson(item as Map<String, dynamic>))
        .toList();
  }

  Future<List<CalendarTask>> listTasks({String? from, String? to}) async {
    final query = (from != null && to != null)
        ? <String, String>{'from': from, 'to': to}
        : null;
    final data = await _requestJson('GET', '/api/tasks', query: query);
    final list = data['tasks'] as List<dynamic>? ?? const [];
    return list
        .map((item) => CalendarTask.fromJson(item as Map<String, dynamic>))
        .toList();
  }

  Future<CalendarTask> createTask({
    String? title,
    String? notes,
    String? dueDate,
    String? dueTime,
  }) async {
    final data = await _requestJson(
      'POST',
      '/api/tasks',
      body: {
        'title': ?title,
        'notes': ?notes,
        'dueDate': ?dueDate,
        'dueTime': ?dueTime,
      },
    );
    return CalendarTask.fromJson(data);
  }

  Future<CalendarTask> updateTask(
    String taskId, {
    String? title,
    String? notes,
    String? dueDate,
    bool clearDueDate = false,
    String? dueTime,
    bool clearDueTime = false,
    bool? completed,
  }) async {
    final encodedId = Uri.encodeComponent(taskId);
    final data = await _requestJson(
      'PATCH',
      '/api/tasks/$encodedId',
      body: {
        'title': ?title,
        'notes': ?notes,
        if (clearDueDate) 'dueDate': null else 'dueDate': ?dueDate,
        if (clearDueTime) 'dueTime': null else 'dueTime': ?dueTime,
        'completed': ?completed,
      },
    );
    return CalendarTask.fromJson(data);
  }

  Future<void> deleteTask(String taskId) async {
    final encodedId = Uri.encodeComponent(taskId);
    await _requestJson('DELETE', '/api/tasks/$encodedId');
  }
  Future<Map<String, dynamic>> _requestJson(
    String method,
    String path, {
    Map<String, String>? query,
    Map<String, dynamic>? body,
  }) async {
    var session = await tokenStore.read();
    if (session == null) {
      throw CalendarApiException('Not paired.');
    }

    var response = await _send(session, method, path, query: query, body: body);
    if (response.statusCode == 401 && session.refreshToken != null) {
      session = await oidcClient.refresh();
      onSessionRefreshed?.call(session);
      response = await _send(session, method, path, query: query, body: body);
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw CalendarApiException(
        'Calendar API error (${response.statusCode}).',
        statusCode: response.statusCode,
      );
    }
    if (response.body.isEmpty) return const {};
    return jsonDecode(response.body) as Map<String, dynamic>;
  }

  Future<http.Response> _send(
    PairingSession session,
    String method,
    String path, {
    Map<String, String>? query,
    Map<String, dynamic>? body,
  }) {
    final base = Uri.parse(session.appUrl.replaceAll(RegExp(r'/+$'), ''));
    final uri = base.replace(
      path: '${base.path}$path',
      queryParameters: query,
    );
    final headers = <String, String>{
      'authorization': 'Bearer ${session.accessToken}',
      if (body != null) 'content-type': 'application/json',
    };

    switch (method) {
      case 'GET':
        return httpClient.get(uri, headers: headers);
      case 'POST':
        return httpClient.post(
          uri,
          headers: headers,
          body: body != null ? jsonEncode(body) : null,
        );
      case 'PUT':
        return httpClient.put(
          uri,
          headers: headers,
          body: body != null ? jsonEncode(body) : null,
        );
      case 'PATCH':
        return httpClient.patch(
          uri,
          headers: headers,
          body: body != null ? jsonEncode(body) : null,
        );
      case 'DELETE':
        return httpClient.delete(uri, headers: headers);
      default:
        throw ArgumentError('Unsupported HTTP method: $method');
    }
  }
}
