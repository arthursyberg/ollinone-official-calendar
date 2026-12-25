import { useId } from "react";
import { t } from "./i18n.ts";
import { TaskItem, type TaskProps } from "./TaskItem.tsx";

/**
 * The sidebar's tasks: a button for a new task and the tasks without a due
 * date, which no view shows (dated ones show on their day).
 */
export function TaskList({ tasks, onToggle, onOpen, onNew }: TaskProps & { onNew(): void }) {
  const headingId = useId();
  const undated = tasks.filter((t) => t.dueDate === null);
  return (
    <section className="calendar-list task-list" aria-labelledby={headingId}>
      <h2 id={headingId}>{t("tasks.heading")}</h2>
      {undated.length > 0 && (
        <ul>
          {undated.map((task) => (
            <li key={task.id}>
              <TaskItem task={task} onToggle={onToggle} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={onNew}>
        {t("tasks.new")}
      </button>
    </section>
  );
}
