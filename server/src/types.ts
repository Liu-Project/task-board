export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'revoked';
export type MyStatus = 'pending' | 'in_progress' | 'done' | 'blocked';
export type StageStatus = 'pending' | 'in_progress' | 'done';

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  avatar_color: string;
  role: string;
  token_version: number;
  created_at: string;
}

export interface TaskRow {
  id: number;
  title: string;
  description: string;
  priority: Priority;
  status: TaskStatus;
  prev_status: string | null;
  owner_id: number;
  start_date: string | null;
  due_date: string | null;
  progress: number;
  estimated_hours: number | null;
  wbs: string | null;
  depends_on_task_id: number | null;
  revoked_at: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StageRow {
  id: number;
  task_id: number;
  name: string;
  note: string;
  sort_order: number;
  status: StageStatus;
  due_date: string | null;
  start_date: string | null;
  progress: number;
  estimated_hours: number | null;
  wbs: string | null;
  depends_on_stage_id: number | null;
  parent_stage_id: number | null;
  created_at: string;
}

export interface ParticipationRow {
  id: number;
  task_id: number;
  user_id: number;
  stage_id: number | null;
  status: MyStatus;
  note: string | null;
  status_changed_at: string;
  overdue_reason: string | null;
  auto_completed: number;
  created_at: string;
  updated_at: string;
}

export interface HistoryRow {
  id: number;
  participation_id: number;
  task_id: number;
  stage_id: number | null;
  user_id: number;
  from_status: string | null;
  to_status: string;
  is_overdue: number;
  note: string | null;
  created_at: string;
}

export interface NotificationRow {
  id: number;
  user_id: number;
  type: string;
  title: string;
  body: string;
  task_id: number | null;
  stage_id: number | null;
  dedupe_key: string;
  read_at: string | null;
  created_at: string;
}

export interface NotificationDto {
  id: number;
  type: string;
  title: string;
  body: string;
  taskId: number | null;
  stageId: number | null;
  readAt: string | null;
  createdAt: string;
}

export interface ApiUser {
  id: number;
  username: string;
  displayName: string;
  avatarColor: string;
}

export interface MyParticipationDto {
  id: number;
  stageId: number | null;
  stageName: string | null;
  status: MyStatus;
  statusChangedAt: string;
  overdueReason: string | null;
  overdue: boolean;
  deadline: string | null;
  /** 是否因串行前驱超期而被读时派生为阻塞 */
  blockedByDependency: boolean;
}

export interface ParticipantDto {
  id: number;
  userId: number;
  displayName: string;
  username: string;
  avatarColor: string;
  stageId: number | null;
  stageName: string | null;
  status: MyStatus;
  statusChangedAt: string;
  overdueReason: string | null;
  overdue: boolean;
  isMe: boolean;
  autoCompleted: boolean;
  /** 是否因串行前驱超期而被读时派生为阻塞 */
  blockedByDependency: boolean;
}

export interface StageDto {
  id: number;
  name: string;
  note: string;
  sortOrder: number;
  status: StageStatus;
  dueDate: string | null;
  startDate: string | null;
  progress: number;
  wbs: string | null;
  estimatedHours: number | null;
  totalHours: number;
  overdue: boolean;
  isParent: boolean;
  isMilestone: boolean;
  canManage: boolean;
  canEditInfo: boolean;
  canEditParticipants: boolean;
  canAddChild: boolean;
  canDelete: boolean;
  canForceComplete: boolean;
  canMarkMilestone: boolean;
  canBulkStatus: boolean;
  dependsOnStageId: number | null;
  dependsOnStageName: string | null;
  parentStageId: number | null;
  parentStageName: string | null;
  participants: ParticipantDto[];
}

export interface StageSummaryDto {
  id: number;
  name: string;
  note: string;
  sortOrder: number;
  status: StageStatus;
  dueDate: string | null;
  startDate: string | null;
  progress: number;
  wbs: string | null;
  dependsOnStageId: number | null;
  parentStageId: number | null;
  participants: ApiUser[];
}

export interface TaskDependencyRef {
  id: number;
  title: string;
  status: TaskStatus;
  dueDate: string | null;
}

export interface TaskListItemDto {
  id: number;
  title: string;
  description: string;
  priority: Priority;
  status: TaskStatus;
  owner: ApiUser;
  startDate: string | null;
  dueDate: string | null;
  progress: number;
  progressDoneHours: number;
  progressTotalHours: number;
  wbs: string | null;
  overdue: boolean;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  isOwner: boolean;
  dependsOnTaskId: number | null;
  dependsOnTask: TaskDependencyRef | null;
  myParticipations: MyParticipationDto[];
  stageCount: number;
  stageDoneCount: number;
  participantCount: number;
  participants: ApiUser[];
  taskParticipants: ApiUser[];
  stages?: StageSummaryDto[];
}

export interface TaskDetailDto extends TaskListItemDto {
  canManage: boolean;
  canForceComplete: boolean;
  canMarkComplete: boolean;
  canBulkStatus: boolean;
  stages: StageDto[];
  participations: ParticipantDto[];
}

export interface HistoryDto {
  id: number;
  userId: number;
  displayName: string;
  avatarColor: string;
  stageId: number | null;
  stageName: string | null;
  fromStatus: string | null;
  toStatus: string;
  isOverdue: boolean;
  note: string | null;
  createdAt: string;
}

export class AppError extends Error {
  statusCode: number;
  errorCode?: string;
  details?: Record<string, unknown>;
  constructor(
    statusCode: number,
    message: string,
    errorCode?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.details = details;
  }
}
