/** Bounded, inert editor snapshot. IDs/names are data, never filesystem paths. */
export interface AnalysisNode {
  id: string;
  name: string;
  className: string;
  source?: string;
  children: AnalysisNode[];
}
export interface AnalysisContext { tree: AnalysisNode; scriptId: string }
