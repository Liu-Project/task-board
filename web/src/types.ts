export interface ApiUser {
  id: number;
  username: string;
  displayName: string;
  avatarColor: string;
}

export interface ApiGroup {
  id: number;
  name: string;
  leaderId: number | null;
  leader: ApiUser | null;
  sortOrder: number;
  createdBy: number;
  members: ApiUser[];
}

export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'revoked';
export type MyStatus = 'pending' | 'in_progress' | 'done' | 'blocked';
export type StageStatus = 'pending' | 'in_progress' | 'done';

export interface Me extends ApiUser {
  role: string;
}

export interface MyParticipation {
  id: number;
  stageId: number | null;
  stageName: string | null;
  status: MyStatus;
  statusChangedAt: string;
  overdueReason: string | null;
  overdue: boolean;
  deadline: string | null;
  blockedByDependency: boolean;
}

export interface Participant {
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
  blockedByDependency: boolean;
}

export interface Stage {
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
  participants: Participant[];
}

export interface StageSummary {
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

export interface TaskListItem {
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
  myParticipations: MyParticipation[];
  stageCount: number;
  stageDoneCount: number;
  participantCount: number;
  participants: ApiUser[];
  taskParticipants: ApiUser[];
  stages?: StageSummary[];
}

export interface TaskDetail extends TaskListItem {
  canManage: boolean;
  canForceComplete: boolean;
  canMarkComplete: boolean;
  canBulkStatus: boolean;
  stages: Stage[];
  participations: Participant[];
}

export interface HistoryItem {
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

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TaskStats {
  total: number;
  pending: number;
  in_progress: number;
  done: number;
  blocked: number;
  overdue: number;
}

export interface MonthlyStat {
  month: string;
  label: string;
  created: number;
  completed: number;
  onTime: number;
  overdueDone: number;
  dueTotal: number;
  dueDone: number;
}

export interface MonthlyStats {
  scope: 'me' | 'all';
  previous: MonthlyStat;
  current: MonthlyStat;
}

export interface Notification {
  id: number;
  type: string;
  title: string;
  body: string;
  taskId: number | null;
  stageId: number | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationList {
  items: Notification[];
  total: number;
  unread: number;
  page: number;
  pageSize: number;
}

export interface StageInput {
  id?: number;
  name: string;
  note?: string;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | null;
  dependsOnIndex?: number | null;
  parentIndex?: number | null;
  participants: number[];
}

export interface TaskInput {
  title: string;
  description: string;
  priority: Priority;
  startDate?: string | null;
  dueDate?: string | null;
  dependsOnTaskId?: number | null;
  stages: StageInput[];
  participants: number[];
}

export interface StageCreateInput {
  name: string;
  note?: string;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | null;
  dependsOnStageId?: number | null;
  parentStageId?: number | null;
  participants?: number[];
}

export interface StageUpdateInput {
  name?: string;
  note?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | null;
  dependsOnStageId?: number | null;
  participants?: number[];
}

export interface ForceDependency {
  type: 'task' | 'stage';
  id: number;
  title?: string;
  name?: string;
  status: string;
  fromStage?: string;
}

export interface TaskImportSkippedRow {
  row: number;
  task: string;
  reason: string;
}

export interface TaskImportResult {
  addedTasks: number;
  addedStages: number;
  skipped: TaskImportSkippedRow[];
  unmatchedOwners: string[];
  warnings: string[];
  taskIds: number[];
}
