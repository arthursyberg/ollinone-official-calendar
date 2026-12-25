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

class CalendarTask {
  const CalendarTask({
    required this.id,
    required this.title,
    required this.notes,
    required this.dueDate,
    required this.dueTime,
    required this.completed,
    required this.completedAt,
  });

  final String id;
  final String title;
  final String notes;
  final String? dueDate;
  final String? dueTime;
  final bool completed;
  final String? completedAt;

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

  Future<List<CalendarTask>> listTasks() async {
    final data = await _requestJson('GET', '/api/tasks');
    final list = data['tasks'] as List<dynamic>? ?? const [];
    return list
        .map((item) => CalendarTask.fromJson(item as Map<String, dynamic>))
        .toList();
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
      case 'PATCH':
        return httpClient.patch(
          uri,
          headers: headers,
          body: body != null ? jsonEncode(body) : null,
        );
      default:
        throw ArgumentError('Unsupported HTTP method: $method');
    }
  }
}
