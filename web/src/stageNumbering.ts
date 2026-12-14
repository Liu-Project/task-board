export interface StageWithParent {
  id: number;
  parentStageId: number | null;
}

/** 已保存阶段的层级编号：根阶段 1/2/3，子阶段 1.1/1.2，孙阶段 1.1.1 */
export function stageNumberMap<T extends StageWithParent>(stages: T[]): Map<number, string> {
  const byParent = new Map<number | null, T[]>();
  for (const s of stages) {
    const key = s.parentStageId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(s);
    byParent.set(key, list);
  }
  const labels = new Map<number, string>();
  const visit = (parentId: number | null, prefix: string) => {
    const list = byParent.get(parentId) ?? [];
    list.forEach((s, i) => {
      const label = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      labels.set(s.id, label);
      visit(s.id, label);
    });
  };
  visit(null, '');
  return labels;
}

export interface StageWithParentIndex {
  parentIndex: number | null;
}

/** WBS 编号排序：按点分段数值比较，1 < 1.1 < 1.1.1 < 2；空值排最后 */
export function compareWbs(a: string | null | undefined, b: string | null | undefined): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const pa = a.split('.').map((p) => Number.parseInt(p, 10));
  const pb = b.split('.').map((p) => Number.parseInt(p, 10));
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x - y;
  }
  return pa.length - pb.length;
}

/** 编辑器中按 parentIndex 计算层级编号（与数组顺序无关） */
export function stageNumberList(stages: StageWithParentIndex[]): string[] {
  const labels: string[] = new Array(stages.length).fill('');
  const byParent = new Map<number | null, number[]>();
  stages.forEach((s, index) => {
    const key = s.parentIndex == null ? null : s.parentIndex;
    const list = byParent.get(key) ?? [];
    list.push(index);
    byParent.set(key, list);
  });
  const visit = (parent: number | null, prefix: string) => {
    const list = byParent.get(parent) ?? [];
    list.forEach((index, i) => {
      const label = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      labels[index] = label;
      visit(index, label);
    });
  };
  visit(null, '');
  let fallback = 0;
  labels.forEach((label, index) => {
    if (!label) {
      fallback += 1;
      labels[index] = String(fallback);
    }
  });
  return labels;
}
