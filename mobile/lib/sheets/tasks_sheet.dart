import 'package:material_ui/material_ui.dart';
import 'package:ollinone_calendar/api/calendar_api.dart';
import 'package:ollinone_calendar/dates/date_utils.dart';
import 'package:ollinone_calendar/theme/studio_paper_theme.dart';

/// Tight-cornered Studio Paper modal sheet for viewing, creating,
/// completing, and deleting household tasks.
class TasksSheet extends StatefulWidget {
  const TasksSheet({
    super.key,
    required this.api,
    required this.initialTasks,
    required this.onTasksChanged,
    this.isOffline = false,
  });

  final CalendarApiClient api;
  final List<CalendarTask> initialTasks;
  final ValueChanged<List<CalendarTask>> onTasksChanged;
  final bool isOffline;

  @override
  State<TasksSheet> createState() => _TasksSheetState();
}

class _TasksSheetState extends State<TasksSheet> {
  final _titleController = TextEditingController();
  late List<CalendarTask> _tasks;
  String? _dueDate;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _tasks = List<CalendarTask>.from(widget.initialTasks);
  }

  @override
  void dispose() {
    _titleController.dispose();
    super.dispose();
  }

  Future<void> _pickDueDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: now,
      firstDate: DateTime(2000),
      lastDate: DateTime(2100),
    );
    if (picked == null) return;
    setState(() => _dueDate = formatYmd(picked));
  }

  Future<void> _createTask() async {
    final title = _titleController.text.trim();
    if (title.isEmpty || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final created = await widget.api.createTask(
        title: title,
        dueDate: _dueDate,
      );
      if (!mounted) return;
      setState(() {
        _tasks = [..._tasks, created];
        _titleController.clear();
        _dueDate = null;
        _busy = false;
      });
      widget.onTasksChanged(_tasks);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString();
        _busy = false;
      });
    }
  }

  Future<void> _toggleTask(CalendarTask task) async {
    final next = !task.completed;
    final previous = _tasks;
    setState(() {
      _tasks = _tasks
          .map((t) => t.id == task.id ? t.copyWith(completed: next) : t)
          .toList();
    });
    widget.onTasksChanged(_tasks);

    try {
      final updated = await widget.api.updateTask(task.id, completed: next);
      if (!mounted) return;
      setState(() {
        _tasks = _tasks.map((t) => t.id == task.id ? updated : t).toList();
      });
      widget.onTasksChanged(_tasks);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _tasks = previous;
        _error = err.toString();
      });
      widget.onTasksChanged(_tasks);
    }
  }

  Future<void> _deleteTask(CalendarTask task) async {
    final previous = _tasks;
    setState(() {
      _tasks = _tasks.where((t) => t.id != task.id).toList();
    });
    widget.onTasksChanged(_tasks);

    try {
      await widget.api.deleteTask(task.id);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _tasks = previous;
        _error = err.toString();
      });
      widget.onTasksChanged(_tasks);
    }
  }

  @override
  Widget build(BuildContext context) {
    final paper = StudioPaperTheme.of(context);

    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.85,
      ),
      child: Container(
        key: const Key('tasks-sheet'),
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
                        'Tasks',
                        style: paper.displayStyle(fontSize: 20),
                      ),
                    ),
                    IconButton(
                      icon: Icon(Icons.close, color: paper.ink2, size: 20),
                      onPressed: () => Navigator.of(context).pop(),
                      tooltip: 'Close',
                    ),
                  ],
                ),
              ),
              Container(height: 1, color: paper.line),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 8),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('task-title-input'),
                        controller: _titleController,
                        enabled: !widget.isOffline,
                        decoration: InputDecoration(
                          hintText: 'New task...',
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(paper.r),
                          ),
                        ),
                        onSubmitted: widget.isOffline ? null : (_) => _createTask(),
                      ),
                    ),
                    const SizedBox(width: 6),
                    IconButton(
                      icon: Icon(
                        Icons.event_outlined,
                        color: _dueDate != null ? paper.accent : paper.ink3,
                        size: 20,
                      ),
                      onPressed: widget.isOffline ? null : _pickDueDate,
                      tooltip: _dueDate ?? 'Set due date',
                    ),
                    const SizedBox(width: 4),
                    ElevatedButton(
                      key: const Key('task-add-button'),
                      onPressed:
                          (_busy || widget.isOffline) ? null : _createTask,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: paper.accent,
                        foregroundColor: paper.accentInk,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(paper.r),
                        ),
                      ),
                      child: const Text('Add'),
                    ),
                  ],
                ),
              ),
              if (_dueDate != null)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  child: Text(
                    'Due: $_dueDate',
                    style: TextStyle(color: paper.accent, fontSize: 12),
                  ),
                ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 4,
                  ),
                  child: Text(
                    _error!,
                    style: TextStyle(color: paper.danger, fontSize: 12.5),
                  ),
                ),
              Flexible(
                child: _tasks.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text(
                          'No tasks yet',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: paper.ink3, fontSize: 13.5),
                        ),
                      )
                    : ListView.separated(
                        shrinkWrap: true,
                        padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
                        itemCount: _tasks.length,
                        separatorBuilder: (_, _) =>
                            Container(height: 1, color: paper.line),
                        itemBuilder: (context, index) {
                          final task = _tasks[index];
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            child: Row(
                              children: [
                                InkWell(
                                  key: Key('task-toggle-${task.id}'),
                                  onTap: widget.isOffline
                                      ? null
                                      : () => _toggleTask(task),
                                  borderRadius: BorderRadius.circular(paper.rXs),
                                  child: Padding(
                                    padding: const EdgeInsets.all(4),
                                    child: Icon(
                                      task.completed
                                          ? Icons.check_box
                                          : Icons.check_box_outline_blank,
                                      color: task.completed
                                          ? paper.accent
                                          : paper.ink3,
                                      size: 20,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        task.title.isEmpty
                                            ? '(Untitled task)'
                                            : task.title,
                                        style: TextStyle(
                                          color: task.completed
                                              ? paper.ink3
                                              : paper.ink,
                                          fontSize: 14,
                                          fontWeight: FontWeight.w500,
                                          decoration: task.completed
                                              ? TextDecoration.lineThrough
                                              : null,
                                        ),
                                      ),
                                      if (task.dueDate != null)
                                        Text(
                                          task.dueTime != null
                                              ? '${task.dueDate} ${task.dueTime}'
                                              : task.dueDate!,
                                          style: TextStyle(
                                            color: paper.ink3,
                                            fontSize: 11.5,
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                                IconButton(
                                  key: Key('task-delete-${task.id}'),
                                  icon: Icon(
                                    Icons.delete_outline,
                                    color: paper.ink3,
                                    size: 18,
                                  ),
                                  onPressed: widget.isOffline
                                      ? null
                                      : () => _deleteTask(task),
                                  tooltip: 'Delete task',
                                ),
                              ],
                            ),
                          );
                        },
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
