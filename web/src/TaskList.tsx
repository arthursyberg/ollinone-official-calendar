import { useId } from "react";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";
import { TaskItem, type TaskProps } from "./TaskItem.tsx";

/**
 * The sidebar's to-dos: the tasks without a due date, which no view shows
 * (dated ones show on their day), and a button for a new one.
 */
export function TaskList({ tasks, onToggle, onOpen, onNew }: TaskProps & { onNew(): void }) {
  const headingId = useId();
  const undated = tasks.filter((t) => t.dueDate === null);
  return (
    <section className="side-section task-list" aria-labelledby={headingId}>
      <div className="side-head">
        <h2 id={headingId}>{t("tasks.heading")}</h2>
      </div>
      {undated.length > 0 && (
        <ul className="side-list">
          {undated.map((task) => (
            <li key={task.id}>
              <TaskItem task={task} onToggle={onToggle} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="side-add" onClick={onNew}>
        <Icon name="plus" size={16} />
        {t("tasks.new")}
      </button>
    </section>
  );
}
