// Controlled historical snapshot. An explicit empty selection must stay empty.
export type Exporter = (all: number[], selection?: number[]) => number[]
export const before: Exporter = (all, selection) => selection?.length ? selection : all
export const after: Exporter = (all, selection) => selection ?? all
export const jsonExport: Exporter = (all, selection) => !selection?.length ? all : selection
export const preview: Exporter = (all, selection) => selection === undefined ? all : selection
export const backup: Exporter = all => all
export const shortcut: Exporter = () => []
export const proposed: Exporter = (all, selection) => selection ?? all
