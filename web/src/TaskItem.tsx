import type { Task } from "./api.ts";
import { atMinutes, formatTime, parseIsoDate } from "./dates.ts";
import { t } from "./i18n.ts";

/** What every view needs to show tasks: the tasks it may show, and what ticking or clicking one does. */
export interface TaskProps {
  tasks: Task[];
  onToggle(task: Task, completed: boolean): void;
  onOpen(task: Task): void;
}

/** The tasks due on `date` (`YYYY-MM-DD`), in the server's order (untimed first, then by time). */
export function tasksOn(tasks: Task[], date: string): Task[] {
  return tasks.filter((t) => t.dueDate === date);
}

/** The task's due time as the browser shows times, or "". */
export function dueTimeText(task: Task): string {
  const day = parseIsoDate(task.dueDate);
  if (!day || !task.dueTime) return "";
  const [h, m] = task.dueTime.split(":").map(Number);
  return formatTime(atMinutes(day, h! * 60 + m!));
}

/**
 * One task: a tick box (named by the task's title) to complete or reopen
 * it, and the title to open it. Completed tasks fade.
 */
export function TaskItem({ task, onToggle, onOpen, className }: { task: Task; className?: string } & Omit<TaskProps, "tasks">) {
  const title = task.title || t("event.noTitle");
  const time = dueTimeText(task);
  return (
    <div className={["task", task.completed && "done", className].filter(Boolean).join(" ")} data-task>
      <input type="checkbox" aria-label={title} checked={task.completed} onChange={(e) => onToggle(task, e.target.checked)} />
      <button type="button" className="task-open" aria-label={[title, time].filter(Boolean).join(", ")} onClick={() => onOpen(task)}>
        {time && <span className="task-time">{time}</span>}
        <span className="task-title">{title}</span>
      </button>
    </div>
  );
}

/** The tasks of one day, for a view's day header or cell. */
export function DayTasks({ date, tasks, onToggle, onOpen }: { date: string } & TaskProps) {
  const due = tasksOn(tasks, date);
  if (due.length === 0) return null;
  return (
    <div className="day-tasks">
      {due.map((task) => (
        <TaskItem key={task.id} task={task} onToggle={onToggle} onOpen={onOpen} />
      ))}
    </div>
  );
}
