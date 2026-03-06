export type GestureEventType =
  | "click"
  | "doubleClick"
  | "dragStart"
  | "dragMove"
  | "dragEnd";

export interface TransformState {
  x: number;
  y: number;
  zoom: number;
  angle: number;
}

export interface GestureState extends TransformState {
  dragging: boolean;
  pinching: boolean;
  isPressed: boolean;
  lastClickAt: number;
  pointerX: number;
  pointerY: number;
}

export interface SetStateOptions {
  immediate?: boolean;
  damping?: number | Partial<Record<"pan" | "rotate" | "zoom", number>>;
}

export interface GestureEventPayload {
  type: GestureEventType;
  target: HTMLElement;
  controller: Controller;
  state: GestureState;
  x: number;
  y: number;
  originalEvent: Event;
  dx?: number;
  dy?: number;
  totalX?: number;
  totalY?: number;
}

export type GestureHandler = (event: GestureEventPayload) => void;
export type GestureTarget =
  | HTMLElement
  | string
  | NodeListOf<HTMLElement>
  | HTMLElement[];

export interface GestureFeature {
  readonly type: string;
  readonly options: Record<string, unknown>;
}

export interface DragOptions {
  button?: number;
  threshold?: number;
}

export interface ClickOptions {
  button?: number;
  maxDistance?: number;
  maxDelay?: number;
}

export interface DoubleClickOptions {
  button?: number;
  delay?: number;
  maxDistance?: number;
}

export interface PanOptions {
  axis?: "x" | "y" | "both";
  damping?: number;
}

export interface RotateOptions {
  damping?: number;
}

export interface ZoomOptions {
  min?: number;
  max?: number;
  damping?: number;
  wheel?: boolean;
  pinch?: boolean;
}

export interface CssVarsOptions {
  x?: string;
  y?: string;
  zoom?: string;
  angle?: string;
  transform?: boolean | "auto";
  cursor?: boolean | "auto";
  touchAction?: boolean | "auto";
  draggingAttr?: boolean;
}

export declare class Controller {
  readonly target: HTMLElement;

  getState(): GestureState;
  setState(patch?: Partial<TransformState>, options?: SetStateOptions): this;
  reset(event: GestureEventPayload): this;
  reset(next?: Partial<TransformState>, options?: SetStateOptions): this;
  on(type: GestureEventType, handler: GestureHandler): () => void;
  off(type: GestureEventType, handler: GestureHandler): this;
  destroy(): void;
}

export type GroupResetTarget =
  | number
  | HTMLElement
  | Controller
  | GestureEventPayload;

export declare class ControllerGroup {
  readonly targets: HTMLElement[];
  readonly size: number;

  get(targetOrIndex: HTMLElement | number): Controller | undefined;
  getState(): GestureState[];
  getState(targetOrIndex: HTMLElement | number): GestureState | undefined;
  setState(patch?: Partial<TransformState>, options?: SetStateOptions): this;
  reset(
    targetOrPayload: GroupResetTarget,
    next?: Partial<TransformState>,
    options?: SetStateOptions
  ): this;
  resetAll(next?: Partial<TransformState>, options?: SetStateOptions): this;
  forEach(
    fn: (controller: Controller, target: HTMLElement, index: number) => void
  ): this;
  on(type: GestureEventType, handler: GestureHandler): () => void;
  off(type: GestureEventType, handler: GestureHandler): this;
  destroy(): void;
}

export interface GestureFactory {
  (
    target: GestureTarget,
    ...features: GestureFeature[]
  ): Controller | ControllerGroup;
  one(target: GestureTarget, ...features: GestureFeature[]): Controller;
  all(target: GestureTarget, ...features: GestureFeature[]): ControllerGroup;
}

declare const gesture: GestureFactory;

export function drag(options?: DragOptions): GestureFeature;
export function click(options?: ClickOptions): GestureFeature;
export function doubleClick(options?: DoubleClickOptions): GestureFeature;
export function pan(options?: PanOptions): GestureFeature;
export function rotate(options?: RotateOptions): GestureFeature;
export function zoom(options?: ZoomOptions): GestureFeature;
export function cssVars(options?: CssVarsOptions): GestureFeature;

export default gesture;
