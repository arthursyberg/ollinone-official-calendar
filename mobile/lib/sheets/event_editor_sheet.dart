import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Tight-cornered Studio Paper modal sheet for creating or editing an event,
/// supporting Quick Add parsing and a collapsed-by-default "More options" disclosure.
class EventEditorSheet extends StatefulWidget {
  const EventEditorSheet({
    super.key,
    required this.api,
    required this.calendars,
    required this.defaultTimeZone,
    required this.initialDate,
    required this.onSave,
    this.existingEvent,
  });

  final CalendarApiClient api;
  final List<CalendarInfo> calendars;
  final String defaultTimeZone;
  final DateTime initialDate;
  final Future<void> Function(EventInput input) onSave;
  final CalendarEvent? existingEvent;

  @override
  State<EventEditorSheet> createState() => _EventEditorSheetState();
}

class _EventEditorSheetState extends State<EventEditorSheet> {
  final _quickAddController = TextEditingController();
  late final TextEditingController _titleController;
  late final TextEditingController _locationController;
  late final TextEditingController _descriptionController;
  late final TextEditingController _startZoneController;
  late final TextEditingController _endZoneController;
  final _guestController = TextEditingController();

  late bool _allDay;
  late DateTime _startDate;
  late TimeOfDay _startTime;
  late DateTime _endDate;
  late TimeOfDay _endTime;
  late String _calendarId;
  late String _showAs;
  late String _visibility;
  late String _kind;
  String? _rrule;
  late List<String> _guests;
  List<CalendarPerson> _peopleSuggestions = const [];

  bool _moreOptionsExpanded = false;
  bool _parsingQuickAdd = false;
  bool _saving = false;
  String? _error;

  bool get _isEditing => widget.existingEvent != null;

  @override
  void initState() {
    super.initState();
    final existing = widget.existingEvent;
    _titleController = TextEditingController(text: existing?.title ?? '');
    _locationController = TextEditingController(text: existing?.location ?? '');
    _descriptionController =
        TextEditingController(text: existing?.description ?? '');
    _startZoneController = TextEditingController(
      text: existing?.timeZone ?? widget.defaultTimeZone,
    );
    _endZoneController = TextEditingController(
      text: existing?.endTimeZone ?? widget.defaultTimeZone,
    );

    _allDay = existing?.allDay ?? false;
    _showAs = existing?.showAs ?? 'busy';
    _visibility = existing?.visibility ?? 'default';
    _kind = existing?.kind ?? 'event';
    _rrule = existing?.rrule;
    _guests = existing != null
        ? existing.guests.map((g) => g.username).toList()
        : <String>[];

    final editableCalendars = widget.calendars
        .where((c) => c.role == 'owner' || c.role == 'editor')
        .toList();
    _calendarId = existing?.calendarId ??
        editableCalendars
            .where((c) => c.isDefault)
            .map((c) => c.id)
            .firstOrNull ??
        editableCalendars.firstOrNull?.id ??
        widget.calendars.firstOrNull?.id ??
        '';

    if (existing != null) {
      if (existing.allDay) {
        final s = DateTime.tryParse(existing.start) ?? widget.initialDate;
        final e = DateTime.tryParse(existing.end) ??
            s.add(const Duration(days: 1));
        _startDate = dateOnly(s);
        _endDate = _inclusiveAllDayEnd(e, _startDate);
        _startTime = const TimeOfDay(hour: 9, minute: 0);
        _endTime = const TimeOfDay(hour: 10, minute: 0);
      } else {
        final s = (DateTime.tryParse(existing.start) ?? widget.initialDate)
            .toLocal();
        final e = (DateTime.tryParse(existing.end) ??
                s.add(const Duration(hours: 1)))
            .toLocal();
        _startDate = dateOnly(s);
        _startTime = TimeOfDay(hour: s.hour, minute: s.minute);
        _endDate = dateOnly(e);
        _endTime = TimeOfDay(hour: e.hour, minute: e.minute);
      }
    } else {
      _startDate = dateOnly(widget.initialDate);
      _endDate = _startDate;
      _startTime = const TimeOfDay(hour: 9, minute: 0);
      _endTime = const TimeOfDay(hour: 10, minute: 0);
    }
  }

  @override
  void dispose() {
    _quickAddController.dispose();
    _titleController.dispose();
    _locationController.dispose();
    _descriptionController.dispose();
    _startZoneController.dispose();
    _endZoneController.dispose();
    _guestController.dispose();
    super.dispose();
  }

  Future<void> _runQuickAdd() async {
    final text = _quickAddController.text.trim();
    if (text.isEmpty || _parsingQuickAdd) return;
    setState(() {
      _parsingQuickAdd = true;
      _error = null;
    });
    try {
      final draft = await widget.api.quickAdd(text);
      if (!mounted) return;
      setState(() {
        _titleController.text = draft.title;
        _locationController.text = draft.location;
        _allDay = draft.allDay;
        _startZoneController.text = draft.timeZone;
        _endZoneController.text = draft.endTimeZone;
        _rrule = draft.rrule;
        if (draft.allDay) {
          final s = DateTime.tryParse(draft.start);
          final e = DateTime.tryParse(draft.end);
          if (s != null) _startDate = dateOnly(s);
          if (e != null) {
            _endDate = _inclusiveAllDayEnd(e, _startDate);
          }
        } else {
          final s = DateTime.tryParse(draft.start)?.toLocal();
          final e = DateTime.tryParse(draft.end)?.toLocal();
          if (s != null) {
            _startDate = dateOnly(s);
            _startTime = TimeOfDay(hour: s.hour, minute: s.minute);
          }
          if (e != null) {
            _endDate = dateOnly(e);
            _endTime = TimeOfDay(hour: e.hour, minute: e.minute);
          }
        }
        _guests = draft.guests
            .map((g) => g.username ?? g.name)
            .where((name) => name.isNotEmpty)
            .toList();
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
      });
    } finally {
      if (mounted) {
        setState(() {
          _parsingQuickAdd = false;
        });
      }
    }
  }

  Future<void> _searchPeople(String query) async {
    final trimmed = query.trim();
    if (trimmed.isEmpty) {
      setState(() => _peopleSuggestions = const []);
      return;
    }
    try {
      final people = await widget.api.searchPeople(trimmed);
      if (!mounted) return;
      setState(() => _peopleSuggestions = people);
    } catch (_) {
      // Ignore autocomplete errors.
    }
  }

  void _addGuest(String username) {
    final trimmed = username.trim();
    if (trimmed.isEmpty || _guests.contains(trimmed)) return;
    setState(() {
      _guests = [..._guests, trimmed];
      _guestController.clear();
      _peopleSuggestions = const [];
    });
  }

  DateTime _inclusiveAllDayEnd(DateTime exclusiveEnd, DateTime startDate) {
    final lastDay = dateOnly(exclusiveEnd).subtract(const Duration(days: 1));
    return lastDay.isBefore(startDate) ? startDate : lastDay;
  }

  String _formatTime(TimeOfDay t) =>
      formatHm(DateTime(0, 1, 1, t.hour, t.minute));

  Future<void> _pickDate(bool isStart) async {
    final initial = isStart ? _startDate : _endDate;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(2000),
      lastDate: DateTime(2100),
    );
    if (picked == null) return;
    setState(() {
      if (isStart) {
        _startDate = dateOnly(picked);
        if (_endDate.isBefore(_startDate)) _endDate = _startDate;
      } else {
        _endDate = dateOnly(picked);
      }
    });
  }

  Future<void> _pickTime(bool isStart) async {
    final initial = isStart ? _startTime : _endTime;
    final picked = await showTimePicker(
      context: context,
      initialTime: initial,
    );
    if (picked == null) return;
    setState(() {
      if (isStart) {
        _startTime = picked;
      } else {
        _endTime = picked;
      }
    });
  }

  Future<void> _submit() async {
    if (_saving) return;
    final title = _titleController.text.trim();
    if (title.isEmpty) {
      setState(() => _error = 'Title is required.');
      return;
    }

    final String startStr;
    final String endStr;
    if (_allDay) {
      if (_endDate.isBefore(_startDate)) {
        setState(() => _error = 'End date must be on or after start date.');
        return;
      }
      startStr = formatYmd(_startDate);
      endStr = formatYmd(_endDate.add(const Duration(days: 1)));
    } else {
      final startDt = DateTime(
        _startDate.year,
        _startDate.month,
        _startDate.day,
        _startTime.hour,
        _startTime.minute,
      );
      final endDt = DateTime(
        _endDate.year,
        _endDate.month,
        _endDate.day,
        _endTime.hour,
        _endTime.minute,
      );
      if (!endDt.isAfter(startDt)) {
        setState(() => _error = 'End time must be after start time.');
        return;
      }
      startStr = startDt.toUtc().toIso8601String();
      endStr = endDt.toUtc().toIso8601String();
    }

    setState(() {
      _saving = true;
      _error = null;
    });

    try {
      final input = EventInput(
        calendarId: _isEditing ? null : _calendarId,
        title: title,
        allDay: _allDay,
        start: startStr,
        end: endStr,
        timeZone: _startZoneController.text.trim().isEmpty
            ? widget.defaultTimeZone
            : _startZoneController.text.trim(),
        endTimeZone: _endZoneController.text.trim().isEmpty
            ? widget.defaultTimeZone
            : _endZoneController.text.trim(),
        location: _locationController.text.trim(),
        description: _descriptionController.text.trim(),
        showAs: _showAs,
        visibility: _visibility,
        kind: _kind,
        rrule: _rrule,
        guests: _isEditing ? null : (_guests.isEmpty ? null : _guests),
      );
      await widget.onSave(input);
      if (mounted) Navigator.of(context).pop(true);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
        _saving = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final editableCalendars = widget.calendars
        .where((c) => c.role == 'owner' || c.role == 'editor')
        .toList();

    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.9,
      ),
      child: Container(
        decoration: BoxDecoration(
          color: paper.surface,
          borderRadius: BorderRadius.vertical(top: Radius.circular(paper.rXl)),
          border: Border.all(color: paper.line),
        ),
        padding: EdgeInsets.only(
          bottom: MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: SafeArea(
          top: false,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 14, 12, 8),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        _isEditing ? 'Edit event' : 'New event',
                        style: paper.displayStyle(fontSize: 20),
                      ),
                    ),
                    IconButton(
                      icon: Icon(Icons.close, color: paper.ink2, size: 20),
                      onPressed: () => Navigator.of(context).pop(false),
                      tooltip: 'Close',
                    ),
                  ],
                ),
              ),
              Container(height: 1, color: paper.line),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    mainAxisSize: MainAxisSize.min,
                    children: [
              if (!_isEditing) ...[
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('quick-add-input'),
                        controller: _quickAddController,
                        decoration: InputDecoration(
                          hintText: 'Quick add (e.g. Lunch Fri 1pm at Bistro)',
                          isDense: true,
                          filled: true,
                          fillColor: paper.surface2,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                            borderSide: BorderSide(color: paper.line2),
                          ),
                          enabledBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                            borderSide: BorderSide(color: paper.line2),
                          ),
                        ),
                        onSubmitted: (_) => _runQuickAdd(),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      key: const Key('quick-add-parse'),
                      onPressed: _parsingQuickAdd ? null : _runQuickAdd,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: paper.accent,
                        side: BorderSide(color: paper.accent),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(paper.r),
                        ),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 12,
                        ),
                      ),
                      child: Text(_parsingQuickAdd ? '...' : 'Parse'),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
              ],
              TextField(
                key: const Key('event-title-input'),
                controller: _titleController,
                decoration: InputDecoration(
                  labelText: 'Title',
                  isDense: true,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(paper.r),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Text(
                    'All day',
                    style: TextStyle(
                      color: paper.ink,
                      fontSize: 13.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  const Spacer(),
                  Switch(
                    key: const Key('event-allday-switch'),
                    value: _allDay,
                    onChanged: (v) => setState(() => _allDay = v),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Row(
                children: [
                  Expanded(
                    child: _PickerTile(
                      label: 'Start',
                      value: _allDay
                          ? formatYmd(_startDate)
                          : '${formatYmd(_startDate)} ${_formatTime(_startTime)}',
                      onTap: () => _pickDate(true),
                    ),
                  ),
                  if (!_allDay) ...[
                    const SizedBox(width: 8),
                    _PickerTile(
                      label: 'Time',
                      value: _formatTime(_startTime),
                      onTap: () => _pickTime(true),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: _PickerTile(
                      label: 'End',
                      value: _allDay
                          ? formatYmd(_endDate)
                          : '${formatYmd(_endDate)} ${_formatTime(_endTime)}',
                      onTap: () => _pickDate(false),
                    ),
                  ),
                  if (!_allDay) ...[
                    const SizedBox(width: 8),
                    _PickerTile(
                      label: 'Time',
                      value: _formatTime(_endTime),
                      onTap: () => _pickTime(false),
                    ),
                  ],
                ],
              ),
              if (!_isEditing && editableCalendars.isNotEmpty) ...[
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: editableCalendars.any((c) => c.id == _calendarId)
                      ? _calendarId
                      : editableCalendars.first.id,
                  decoration: InputDecoration(
                    labelText: 'Calendar',
                    isDense: true,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(paper.r),
                    ),
                  ),
                  items: [
                    for (final cal in editableCalendars)
                      DropdownMenuItem(value: cal.id, child: Text(cal.name)),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _calendarId = v);
                  },
                ),
              ],
              const SizedBox(height: 10),
              TextField(
                key: const Key('event-location-input'),
                controller: _locationController,
                decoration: InputDecoration(
                  labelText: 'Location',
                  isDense: true,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(paper.r),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('event-description-input'),
                controller: _descriptionController,
                maxLines: 2,
                decoration: InputDecoration(
                  labelText: 'Description',
                  isDense: true,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(paper.r),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              InkWell(
                key: const Key('more-options-toggle'),
                onTap: () => setState(
                  () => _moreOptionsExpanded = !_moreOptionsExpanded,
                ),
                borderRadius: BorderRadius.circular(paper.r),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Row(
                    children: [
                      Icon(
                        _moreOptionsExpanded
                            ? Icons.expand_less
                            : Icons.expand_more,
                        color: paper.ink2,
                        size: 20,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'More options',
                        style: TextStyle(
                          color: paper.ink2,
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (_moreOptionsExpanded) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _startZoneController,
                        decoration: InputDecoration(
                          labelText: 'Time zone',
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        controller: _endZoneController,
                        decoration: InputDecoration(
                          labelText: 'End time zone',
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _showAs,
                        decoration: InputDecoration(
                          labelText: 'Show as',
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                        items: const [
                          DropdownMenuItem(value: 'busy', child: Text('Busy')),
                          DropdownMenuItem(value: 'free', child: Text('Free')),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _showAs = v);
                        },
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _visibility,
                        decoration: InputDecoration(
                          labelText: 'Visibility',
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                        items: const [
                          DropdownMenuItem(
                            value: 'default',
                            child: Text('Default'),
                          ),
                          DropdownMenuItem(
                            value: 'public',
                            child: Text('Public'),
                          ),
                          DropdownMenuItem(
                            value: 'private',
                            child: Text('Private'),
                          ),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _visibility = v);
                        },
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: _kind,
                  decoration: InputDecoration(
                    labelText: 'Kind',
                    isDense: true,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(paper.r),
                    ),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'event', child: Text('Event')),
                    DropdownMenuItem(value: 'away', child: Text('Away')),
                    DropdownMenuItem(
                      value: 'focus',
                      child: Text('Focus time'),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _kind = v);
                  },
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String?>(
                  key: const Key('event-repeat-select'),
                  initialValue: _rrule,
                  decoration: InputDecoration(
                    labelText: 'Repeat',
                    isDense: true,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(paper.r),
                    ),
                  ),
                  items: [
                    const DropdownMenuItem<String?>(
                      value: null,
                      child: Text('None'),
                    ),
                    const DropdownMenuItem<String?>(
                      value: 'FREQ=DAILY',
                      child: Text('Daily'),
                    ),
                    const DropdownMenuItem<String?>(
                      value: 'FREQ=WEEKLY',
                      child: Text('Weekly'),
                    ),
                    const DropdownMenuItem<String?>(
                      value: 'FREQ=MONTHLY',
                      child: Text('Monthly'),
                    ),
                    const DropdownMenuItem<String?>(
                      value: 'FREQ=YEARLY',
                      child: Text('Yearly'),
                    ),
                    if (_rrule != null &&
                        !const {
                          'FREQ=DAILY',
                          'FREQ=WEEKLY',
                          'FREQ=MONTHLY',
                          'FREQ=YEARLY',
                        }.contains(_rrule))
                      DropdownMenuItem<String?>(
                        value: _rrule,
                        child: Text('Custom ($_rrule)'),
                      ),
                  ],
                  onChanged: (v) => setState(() => _rrule = v),
                ),
                if (!_isEditing && _kind == 'event') ...[
                  const SizedBox(height: 10),
                  Text(
                    'Guests',
                    style: TextStyle(
                      color: paper.ink2,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 6),
                  if (_guests.isNotEmpty)
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        for (final g in _guests)
                          InputChip(
                            label: Text(g),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(paper.rSm),
                            ),
                            onDeleted: () => setState(() {
                              _guests = _guests.where((x) => x != g).toList();
                            }),
                          ),
                      ],
                    ),
                  const SizedBox(height: 6),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _guestController,
                          decoration: InputDecoration(
                            hintText: 'Add guest username',
                            isDense: true,
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(paper.r),
                            ),
                          ),
                          onChanged: _searchPeople,
                          onSubmitted: _addGuest,
                        ),
                      ),
                      const SizedBox(width: 8),
                      OutlinedButton(
                        onPressed: () => _addGuest(_guestController.text),
                        style: OutlinedButton.styleFrom(
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                        child: const Text('Add'),
                      ),
                    ],
                  ),
                  if (_peopleSuggestions.isNotEmpty)
                    Container(
                      margin: const EdgeInsets.only(top: 4),
                      decoration: BoxDecoration(
                        color: paper.surface2,
                        border: Border.all(color: paper.line),
                        borderRadius: BorderRadius.circular(paper.r),
                      ),
                      child: Column(
                        children: [
                          for (final person in _peopleSuggestions)
                            ListTile(
                              dense: true,
                              title: Text(person.username),
                              onTap: () => _addGuest(person.username),
                            ),
                        ],
                      ),
                    ),
                ],
              ],
              if (_error != null) ...[
                const SizedBox(height: 10),
                Text(
                  _error!,
                  style: TextStyle(color: paper.danger, fontSize: 13),
                ),
              ],
                    ],
                  ),
                ),
              ),
              Container(height: 1, color: paper.line),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 10, 20, 14),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      onPressed:
                          _saving ? null : () => Navigator.of(context).pop(false),
                      child: const Text('Cancel'),
                    ),
                    const SizedBox(width: 8),
                    ElevatedButton(
                      key: const Key('event-save-button'),
                      onPressed: _saving ? null : _submit,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: paper.accent,
                        foregroundColor: paper.accentInk,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(paper.r),
                        ),
                      ),
                      child: Text(_saving ? 'Saving...' : 'Save'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PickerTile extends StatelessWidget {
  const _PickerTile({
    required this.label,
    required this.value,
    required this.onTap,
  });

  final String label;
  final String value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(paper.r),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(
          border: Border.all(color: paper.line2),
          borderRadius: BorderRadius.circular(paper.r),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: TextStyle(color: paper.ink3, fontSize: 11),
            ),
            const SizedBox(height: 2),
            Text(
              value,
              style: TextStyle(
                color: paper.ink,
                fontSize: 13,
                fontWeight: FontWeight.w500,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
