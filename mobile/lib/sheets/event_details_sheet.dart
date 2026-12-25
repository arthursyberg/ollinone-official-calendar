import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/sheets/event_editor_sheet.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Tight-cornered Studio Paper modal sheet showing event details, RSVP actions,
/// and edit/delete actions with a repeating-event scope prompt.
class EventDetailsSheet extends StatefulWidget {
  const EventDetailsSheet({
    super.key,
    required this.api,
    required this.occurrence,
    required this.calendars,
    required this.defaultTimeZone,
    required this.onChanged,
    this.isOffline = false,
  });

  final CalendarApiClient api;
  final CalendarOccurrence occurrence;
  final List<CalendarInfo> calendars;
  final String defaultTimeZone;
  final VoidCallback onChanged;
  final bool isOffline;

  @override
  State<EventDetailsSheet> createState() => _EventDetailsSheetState();
}

class _EventDetailsSheetState extends State<EventDetailsSheet> {
  CalendarEvent? _event;
  bool _loading = true;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (widget.occurrence.busyOnly || widget.occurrence.eventId.isEmpty) {
      setState(() => _loading = false);
      return;
    }
    try {
      final event = await widget.api.getEvent(
        widget.occurrence.eventId,
        occurrence: widget.occurrence.originalStart,
      );
      if (!mounted) return;
      setState(() {
        _event = event;
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
        _loading = false;
      });
    }
  }

  CalendarInfo? get _calendar {
    for (final c in widget.calendars) {
      if (c.id == widget.occurrence.calendarId) return c;
    }
    return null;
  }

  bool get _canEditCalendar {
    final role = _calendar?.role;
    return role == 'owner' || role == 'editor';
  }

  bool get _canEdit {
    if (widget.occurrence.busyOnly) return false;
    if (_canEditCalendar) return true;
    return _event?.guestPermissions.modify == true;
  }

  bool get _canDelete {
    if (widget.occurrence.busyOnly) return false;
    return _canEditCalendar;
  }

  Future<EventScope?> _promptScope(String title) {
    final paper = StudioPaperTheme.of(context);
    return showDialog<EventScope>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: paper.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(paper.rXl),
          side: BorderSide(color: paper.line),
        ),
        title: Text(title, style: paper.displayStyle(fontSize: 18)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _ScopeOptionButton(
              label: 'This event',
              onTap: () => Navigator.of(ctx).pop(EventScope.thisOnly),
            ),
            const SizedBox(height: 6),
            _ScopeOptionButton(
              label: 'This and following events',
              onTap: () => Navigator.of(ctx).pop(EventScope.following),
            ),
            const SizedBox(height: 6),
            _ScopeOptionButton(
              label: 'All events',
              onTap: () => Navigator.of(ctx).pop(EventScope.all),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(null),
            child: const Text('Cancel'),
          ),
        ],
      ),
    );
  }

  Future<void> _handleEdit() async {
    final event = _event;
    if (event == null || _busy) return;

    EventScope? scope;
    if (event.isRepeating && widget.occurrence.originalStart != null) {
      scope = await _promptScope('Edit repeating event');
      if (scope == null || !mounted) return;
    }

    final paper = StudioPaperTheme.of(context);
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(paper.rXl)),
      ),
      builder: (_) => EventEditorSheet(
        api: widget.api,
        calendars: widget.calendars,
        defaultTimeZone: widget.defaultTimeZone,
        initialDate: widget.occurrence.startDateTime ?? DateTime.now(),
        existingEvent: event,
        onSave: (input) async {
          await widget.api.updateEvent(
            event.id,
            input,
            occurrence: scope != null ? widget.occurrence.originalStart : null,
            scope: scope,
          );
        },
      ),
    );

    if (saved == true && mounted) {
      widget.onChanged();
      Navigator.of(context).pop();
    }
  }

  Future<void> _handleDelete() async {
    final event = _event;
    if (event == null || _busy) return;

    EventScope? scope;
    if (event.isRepeating && widget.occurrence.originalStart != null) {
      scope = await _promptScope('Delete repeating event');
      if (scope == null || !mounted) return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.deleteEvent(
        event.id,
        occurrence: scope != null ? widget.occurrence.originalStart : null,
        scope: scope,
      );
      if (!mounted) return;
      widget.onChanged();
      Navigator.of(context).pop();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
        _busy = false;
      });
    }
  }

  Future<void> _respond(String response) async {
    final event = _event;
    if (event == null || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final updated = await widget.api.respondToInvitation(
        event.id,
        response: response,
      );
      if (!mounted) return;
      setState(() {
        _event = CalendarEvent(
          id: event.id,
          calendarId: event.calendarId,
          title: event.title,
          allDay: event.allDay,
          start: event.start,
          end: event.end,
          timeZone: event.timeZone,
          endTimeZone: event.endTimeZone,
          location: event.location,
          description: event.description,
          showAs: event.showAs,
          visibility: event.visibility,
          kind: event.kind,
          rrule: event.rrule,
          originalStart: event.originalStart,
          declineMessage: event.declineMessage,
          organizer: event.organizer,
          guestPermissions: event.guestPermissions,
          guests: event.guests,
          invitation: updated,
        );
        _busy = false;
      });
      widget.onChanged();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
        _busy = false;
      });
    }
  }

  String _formatWhen() {
    final occ = widget.occurrence;
    if (occ.allDay) {
      return 'All day · ${occ.start}';
    }
    final s = occ.startDateTime?.toLocal();
    final e = occ.endDateTime?.toLocal();
    if (s == null || e == null) return '${occ.start} – ${occ.end}';
    final wd = weekdayShortNames[s.weekday - 1];
    final mo = shortMonthNames[s.month - 1];
    return '$wd, $mo ${s.day} · ${formatHm(s)} – ${formatHm(e)}';
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    final calColor = _calendar?.color ?? paper.accent;
    final title = widget.occurrence.busyOnly
        ? 'Busy'
        : (_event?.title ?? widget.occurrence.title);
    final location = _event?.location ?? widget.occurrence.location;
    final description = _event?.description ?? '';
    final rrule = _event?.rrule;

    return Container(
      key: const Key('event-details-sheet'),
      decoration: BoxDecoration(
        color: paper.surface,
        borderRadius: BorderRadius.vertical(top: Radius.circular(paper.rXl)),
        border: Border.all(color: paper.line),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 14,
                    height: 14,
                    margin: const EdgeInsets.only(top: 6, right: 10),
                    decoration: BoxDecoration(
                      color: calColor,
                      borderRadius: BorderRadius.circular(paper.rXs),
                    ),
                  ),
                  Expanded(
                    child: Text(
                      title.isEmpty ? '(Untitled)' : title,
                      style: paper.displayStyle(fontSize: 21),
                    ),
                  ),
                  IconButton(
                    icon: Icon(Icons.close, color: paper.ink2, size: 20),
                    onPressed: () => Navigator.of(context).pop(),
                    tooltip: 'Close',
                  ),
                ],
              ),
              const SizedBox(height: 10),
              _DetailLine(
                icon: Icons.schedule,
                text: _formatWhen(),
              ),
              if (rrule != null && rrule.isNotEmpty) ...[
                const SizedBox(height: 6),
                _DetailLine(icon: Icons.repeat, text: rrule),
              ],
              if (location.isNotEmpty) ...[
                const SizedBox(height: 6),
                _DetailLine(icon: Icons.place_outlined, text: location),
              ],
              if (_loading) ...[
                const SizedBox(height: 12),
                LinearProgressIndicator(
                  minHeight: 2,
                  color: paper.accent,
                  backgroundColor: paper.line,
                ),
              ],
              if (description.isNotEmpty) ...[
                const SizedBox(height: 8),
                _DetailLine(icon: Icons.notes, text: description),
              ],
              if (_event != null && _event!.guests.isNotEmpty) ...[
                const SizedBox(height: 10),
                Text(
                  'Guests',
                  style: TextStyle(
                    color: paper.ink3,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 4),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final g in _event!.guests)
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: paper.surface2,
                          border: Border.all(color: paper.line),
                          borderRadius: BorderRadius.circular(paper.rSm),
                        ),
                        child: Text(
                          '${g.username} (${g.response})',
                          style: TextStyle(color: paper.ink2, fontSize: 12),
                        ),
                      ),
                  ],
                ),
              ],
              if (_event?.invitation != null) ...[
                const SizedBox(height: 12),
                Row(
                  children: [
                    for (final entry in const [
                      ('accepted', 'Yes'),
                      ('tentative', 'Maybe'),
                      ('declined', 'No'),
                    ]) ...[
                      Expanded(
                        child: OutlinedButton(
                          onPressed: (_busy || widget.isOffline)
                              ? null
                              : () => _respond(entry.$1),
                          style: OutlinedButton.styleFrom(
                            backgroundColor:
                                _event!.invitation!.response == entry.$1
                                    ? paper.accentSoft
                                    : null,
                            foregroundColor:
                                _event!.invitation!.response == entry.$1
                                    ? paper.accent
                                    : paper.ink2,
                            side: BorderSide(
                              color: _event!.invitation!.response == entry.$1
                                  ? paper.accent
                                  : paper.line2,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(paper.r),
                            ),
                          ),
                          child: Text(entry.$2),
                        ),
                      ),
                      if (entry.$1 != 'declined') const SizedBox(width: 6),
                    ],
                  ],
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(
                  _error!,
                  style: TextStyle(color: paper.danger, fontSize: 13),
                ),
              ],
              if (_event != null && (_canEdit || _canDelete)) ...[
                const SizedBox(height: 16),
                Container(height: 1, color: paper.line),
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    if (_canDelete)
                      OutlinedButton.icon(
                        key: const Key('event-details-delete'),
                        onPressed:
                            (_busy || widget.isOffline) ? null : _handleDelete,
                        icon: Icon(
                          Icons.delete_outline,
                          color: paper.danger,
                          size: 18,
                        ),
                        label: Text(
                          'Delete',
                          style: TextStyle(color: paper.danger),
                        ),
                        style: OutlinedButton.styleFrom(
                          side: BorderSide(color: paper.danger),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                      ),
                    if (_canDelete && _canEdit) const SizedBox(width: 8),
                    if (_canEdit)
                      ElevatedButton.icon(
                        key: const Key('event-details-edit'),
                        onPressed:
                            (_busy || widget.isOffline) ? null : _handleEdit,
                        icon: const Icon(Icons.edit_outlined, size: 18),
                        label: const Text('Edit'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: paper.accent,
                          foregroundColor: paper.accentInk,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _DetailLine extends StatelessWidget {
  const _DetailLine({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 17, color: paper.ink3),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: TextStyle(color: paper.ink2, fontSize: 13.5, height: 1.35),
          ),
        ),
      ],
    );
  }
}

class _ScopeOptionButton extends StatelessWidget {
  const _ScopeOptionButton({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);
    return OutlinedButton(
      onPressed: onTap,
      style: OutlinedButton.styleFrom(
        alignment: Alignment.centerLeft,
        foregroundColor: paper.ink,
        side: BorderSide(color: paper.line2),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(paper.r),
        ),
      ),
      child: Text(label),
    );
  }
}
