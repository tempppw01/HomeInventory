"use client";

import {
  CheckCircle2, Plus, Trash2, ListTodo, Repeat2,
} from "lucide-react";
import { FormEvent, useContext, useState } from "react";
import type { HouseholdTask, TaskRecurrence } from "@/types";
import { Badge, Button, Empty, Field, ListRow, Panel, Screen } from "@/components/ui-kit";
import { useConfirm } from "@/components/confirm-dialog";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { copyToClipboard } from "@/lib/clipboard";
import { RECURRENCE_LABELS, recurrenceLabel } from "@/lib/task-recurrence";
import { DatePicker } from "@/components/date-picker";
import { ReadOnlyContext, dateInputValue, taskDatePresets, request } from "../shared";
import { Modal } from "./modals";
export const recurrenceLabels = RECURRENCE_LABELS;
export function TasksView({ tasks, onAdd, onToggle, onDelete }: { tasks: HouseholdTask[]; onAdd: () => void; onToggle: (task: HouseholdTask) => void; onDelete: (task: HouseholdTask) => void }) {
  // 只读账号看得到任务,但不能新增 / 完成 / 删除 —— 这些动作接口一律 403,界面上就不该给
  // (此前整个视图没有处理 readOnly:点下去只会拿到一个看不懂的失败)。
  const readOnly = useContext(ReadOnlyContext);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dueSoon = tasks.filter((task) => new Date(task.dueAt).getTime() <= today.getTime() + 7 * 86400000);
  const [page, setPage] = useState(1);
  const visibleTasks = tasks.slice(0, page * 20);
  const summary = tasks.length ? `接下来 7 天有 ${dueSoon.length} 项任务` : "还没有安排任务,从一个会重复的小事开始";
  return (
    <Screen
      title="家庭任务"
      description="把清洁、保养和日常小事,安排成不会忘记的节奏。"
      actions={!readOnly ? <Button variant="primary" onClick={onAdd} className="flex min-h-11 items-center gap-2" aria-label="安排任务"><Plus size={18} /><span className="desktop-only">安排任务</span></Button> : null}
    >
      <Panel
        title="任务清单"
        description={<span className="inline-flex items-center gap-1.5"><Repeat2 size={14} />{summary}</span>}
        actions={tasks.length ? <span className="shrink-0 text-xs font-bold muted">共 {tasks.length} 项</span> : undefined}
      >
        {tasks.length ? <>{visibleTasks.map((task) => <TaskRow key={task.id} task={task} onToggle={() => onToggle(task)} onDelete={() => onDelete(task)} />)}{visibleTasks.length < tasks.length && <div className="flex justify-center border-t pt-3" style={{ borderColor: "var(--hairline)" }}><button type="button" className="btn-ghost min-h-11 px-5 text-sm" onClick={() => setPage((current) => current + 1)}>还有 {tasks.length - visibleTasks.length} 项任务,加载更多</button></div>}</>
 : <Empty icon={ListTodo} title="还没有安排任务" text="从一次清洁或保养开始,让家务变得有节奏。" action={readOnly ? undefined : <button onClick={onAdd} className="btn-primary min-h-11 px-4">安排第一个任务</button>} />}
      </Panel>
    </Screen>
  );
}

export function TaskModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [dueAt, setDueAt] = useState(dateInputValue()); const [recurrence, setRecurrence] = useState<TaskRecurrence>("NONE"); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  const [owner, setOwner] = useState("");
  const taskNote = owner.trim() ? ["负责人 · " + owner.trim(), description].filter(Boolean).join(" · ") : description;
  const [initialDraft] = useState(() => ({ title: "", description: "", dueAt }));
  const dirty = Boolean(owner.trim()) || recurrence !== "NONE" || title.trim() !== initialDraft.title || description.trim() !== initialDraft.description || dueAt !== initialDraft.dueAt;
  const askConfirm = useConfirm();
  const requestClose = async () => {
    if (saving) return;
    if (!dirty) { onClose(); return; }
    const confirmed = await askConfirm("已填写的内容会被丢弃,确定关闭吗?", { title: "放弃这次的任务?", confirmLabel: "放弃并关闭", cancelLabel: "继续填写" });
    if (confirmed) onClose();
  };
  const submit = async (event: FormEvent) => { event.preventDefault(); if (saving) return; if (taskNote.length > 500) { setError("负责人和备注合计不能超过 500 字"); return; } if (!dueAt) { setError("请先选择下次日期"); return; } setError(""); setSaving(true); try { await request("/api/tasks", { method: "POST", body: JSON.stringify({ title, description: taskNote, dueAt, recurrence }) }); onSaved(); } catch (error) { setError(error instanceof Error ? error.message : "保存失败"); } finally { setSaving(false); } };
  return <Modal title="安排一个任务" subtitle="把容易忘记的小事,交给日历记着。" onClose={requestClose}><form onSubmit={submit} className="space-y-3" aria-busy={saving}><Field label="任务名称"><input autoFocus required maxLength={80} disabled={saving} className="input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如:每 3 个月清洁一次洗衣机" /></Field><Field label="负责人（可选）"><input maxLength={30} disabled={saving} className="input" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="姓名会附在备注开头" /></Field><Field label="备注(可选)" hint={taskNote.length >= 480 ? `已填 ${taskNote.length}/500 字,超出会被服务端拒绝` : undefined}><input maxLength={500} disabled={saving} className="input" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="例如:清洁滤网和胶圈" /></Field><div className="grid grid-cols-2 gap-3"><Field label="下次日期" hint="到那天会出现在任务列表;可以选今天、明天或更远。"><DatePicker value={dueAt} onChange={setDueAt} label="下次日期" presets={taskDatePresets()} clearable={false} pastHint="ago" disabled={saving} /></Field><Field label="重复周期"><select className="input" disabled={saving} value={recurrence} onChange={(event) => setRecurrence(event.target.value as TaskRecurrence)}>{Object.entries(recurrenceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field></div>{error && <p className="m-0 rounded-xl p-2.5 text-sm text-red-500" style={{ background: "#ffe8eb" }}>{error}</p>}<div className="flex gap-3 pt-2"><button type="button" onClick={requestClose} disabled={saving} className="btn-ghost min-h-11 flex-1">取消</button><button disabled={saving} className="btn-primary min-h-11 flex-1">{saving ? "保存中..." : "安排任务"}</button></div></form></Modal>;
}


/** 任务清单的一行:右键可「完成 / 复制任务名 / 删除」。抽成组件是因为 hook 不能写在 map 回调里。 */
function TaskRow({ task, onToggle, onDelete }: { task: HouseholdTask; onToggle: () => void; onDelete: () => void }) {
  // 行上的「完成 / 删除」也是写操作,只读账号不该看到。
  const readOnly = useContext(ReadOnlyContext);
  const context = useContextMenu();
  const due = new Date(task.dueAt);
  const overdue = due.getTime() < new Date().setHours(0, 0, 0, 0);
  const contextItems: ContextMenuItem[] = [
    ...(readOnly ? [] : [{ label: "完成这次", onClick: onToggle }]),
    { label: "复制任务名", onClick: () => { void copyToClipboard(task.title); } },
    ...(readOnly ? [] : [{ label: "删除任务", danger: true, separatorBefore: true, onClick: onDelete }]),
  ];
  return (
    <>
      <div onContextMenu={context.onContextMenu}>
        <ListRow
          icon={ListTodo}
          title={task.title}
          meta={
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0">{overdue ? "已到期" : `到期 ${due.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}`}</span>
              <span className="shrink-0" aria-hidden="true">·</span>
              <Badge tone={overdue ? "danger" : "neutral"}>{recurrenceLabel(task.recurrence)}</Badge>
              {task.description && <><span className="shrink-0" aria-hidden="true">·</span><span className="min-w-0 truncate">{task.description}</span></>}
            </span>
          }
          trailing={
            <span className="flex shrink-0 items-center gap-1.5">
              {!readOnly && <Button variant="secondary" size="sm" onClick={onToggle} className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-2.5 text-xs font-bold sm:min-h-10" aria-label={`完成「${task.title}」`}>
                <CheckCircle2 size={17} /><span className="hidden sm:inline">完成</span>
              </Button>}
              {!readOnly && <button onClick={onDelete} className="icon-action min-h-11 min-w-11 sm:min-h-10 sm:min-w-10" aria-label="删除任务"><Trash2 size={15} /></button>}
            </span>
          }
        />
      </div>
      <ContextMenu menu={context.menu} items={contextItems} onClose={context.close} />
    </>
  );
}
