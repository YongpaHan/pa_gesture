const FEATURE_TOKEN = Symbol("pa_gesture.feature");
const EVENT_TYPES = [
  "click",
  "doubleClick",
  "dragStart",
  "dragMove",
  "dragEnd",
];
const DEFAULT_TRANSFORM = Object.freeze({
  x: 0,
  y: 0,
  zoom: 1,
  angle: 0,
});
const EPSILON = 0.0001;

class EventEmitter {
  constructor() {
    this.listeners = new Map();
  }

  on(type, handler) {
    if (typeof handler !== "function") {
      throw new TypeError("Event handler must be a function.");
    }

    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }

    const set = this.listeners.get(type);
    set.add(handler);
    return () => this.off(type, handler);
  }

  off(type, handler) {
    const set = this.listeners.get(type);
    if (!set) {
      return this;
    }

    set.delete(handler);
    if (set.size === 0) {
      this.listeners.delete(type);
    }
    return this;
  }

  emit(type, payload) {
    const set = this.listeners.get(type);
    if (!set || set.size === 0) {
      return;
    }

    for (const handler of Array.from(set)) {
      handler(payload);
    }
  }

  clear() {
    this.listeners.clear();
  }
}

export class Controller {
  constructor(target, features = []) {
    if (!isElement(target)) {
      throw new TypeError("Controller target must be an HTMLElement.");
    }

    this.target = target;
    this._window = getWindow(target);
    this._emitter = new EventEmitter();
    this._destroyed = false;
    this._rafId = 0;
    this._animationOverride = null;
    this._activePointers = new Map();
    this._primarySession = null;
    this._pendingClick = null;
    this._lastTap = null;
    this._managedStyleRestore = null;

    this._current = { ...DEFAULT_TRANSFORM };
    this._target = { ...DEFAULT_TRANSFORM };
    this._state = {
      dragging: false,
      pinching: false,
      isPressed: false,
      lastClickAt: 0,
      pointerX: 0,
      pointerY: 0,
    };

    this._featureSet = normalizeFeatureSet(features);
    this._dragFeature = pickLastFeature(this._featureSet.drag);
    this._clickFeature = pickLastFeature(this._featureSet.click);
    this._doubleClickFeature = pickLastFeature(this._featureSet.doubleClick);
    this._panFeature = pickLastFeature(this._featureSet.pan);
    this._rotateFeature = pickLastFeature(this._featureSet.rotate);
    this._zoomFeature = pickLastFeature(this._featureSet.zoom);
    this._cssVarsFeatures = this._featureSet.cssVars;
    this._managedCssVarsFeature = pickLastFeature(this._featureSet.cssVars);

    this._bindPublicMethods();
    this._bindHandlers();
    this._setupManagedStyles();
    this._bindEvents();
    this._applyOutputs();
  }

  getState() {
    return createStateSnapshot(this._current, this._state);
  }

  setState(patch = {}, options = {}) {
    ensureNotDestroyed(this);
    applyTransformPatch(this._target, patch, this._zoomFeature);
    const immediate = options.immediate ?? true;

    if (immediate) {
      this._animationOverride = null;
      applyTransformPatch(this._current, patch, this._zoomFeature);
      this._applyOutputs();
      return this;
    }

    this._animationOverride = createAnimationOverride(options.damping);
    this._requestFrame();
    return this;
  }

  reset(next = {}, options = {}) {
    if (looksLikeGesturePayload(next)) {
      next = {};
      options = {};
    }

    return this.setState(
      {
        ...DEFAULT_TRANSFORM,
        ...next,
      },
      {
        immediate: false,
        ...options,
      }
    );
  }

  on(type, handler) {
    ensureNotDestroyed(this);
    return this._emitter.on(type, handler);
  }

  off(type, handler) {
    ensureNotDestroyed(this);
    this._emitter.off(type, handler);
    return this;
  }

  destroy() {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this.target.removeEventListener("pointerdown", this._onPointerDown);
    this._window.removeEventListener("pointermove", this._onPointerMove);
    this._window.removeEventListener("pointerup", this._onPointerUp);
    this._window.removeEventListener("pointercancel", this._onPointerCancel);

    if (this._zoomFeature?.options.wheel) {
      this.target.removeEventListener("wheel", this._onWheelZoom);
    }

    if (this._rafId) {
      cancelFrame(this._rafId, this._window);
      this._rafId = 0;
    }

    this._clearPendingClick();
    this._activePointers.clear();
    this._primarySession = null;
    this._emitter.clear();

    this._restoreManagedStyles();
  }

  _bindPublicMethods() {
    this.getState = this.getState.bind(this);
    this.setState = this.setState.bind(this);
    this.reset = this.reset.bind(this);
    this.on = this.on.bind(this);
    this.off = this.off.bind(this);
    this.destroy = this.destroy.bind(this);
  }

  _bindHandlers() {
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onPointerCancel = this._handlePointerCancel.bind(this);
    this._onWheelZoom = this._handleWheelZoom.bind(this);
    this._onFrame = this._tick.bind(this);
  }

  _setupManagedStyles() {
    if (!this._managedCssVarsFeature) {
      return;
    }

    const options = this._managedCssVarsFeature.options;
    const manageTouchAction = shouldManageTouchAction(this, options);
    const manageCursor = shouldManageCursor(this, options);
    const manageTransform = shouldManageTransform(this, options);
    const manageDraggingAttr = Boolean(options.draggingAttr);

    if (
      !manageTouchAction &&
      !manageCursor &&
      !manageTransform &&
      !manageDraggingAttr
    ) {
      return;
    }

    this._managedStyleRestore = {
      touchAction: manageTouchAction ? this.target.style.touchAction : null,
      cursor: manageCursor ? this.target.style.cursor : null,
      transform: manageTransform ? this.target.style.transform : null,
      transformBase: manageTransform
        ? readComputedTransform(this.target, this._window)
        : "",
      hadDraggingAttr: manageDraggingAttr
        ? hasAttribute(this.target, "data-pa-dragging")
        : false,
      draggingAttrValue: manageDraggingAttr
        ? getAttribute(this.target, "data-pa-dragging")
        : null,
    };

    if (manageTouchAction) {
      this.target.style.touchAction = "none";
    }
  }

  _bindEvents() {
    this.target.addEventListener("pointerdown", this._onPointerDown);
    this._window.addEventListener("pointermove", this._onPointerMove);
    this._window.addEventListener("pointerup", this._onPointerUp);
    this._window.addEventListener("pointercancel", this._onPointerCancel);

    if (this._zoomFeature?.options.wheel) {
      this.target.addEventListener("wheel", this._onWheelZoom, {
        passive: false,
      });
    }
  }

  _handlePointerDown(event) {
    if (this._destroyed) {
      return;
    }

    if (!this._acceptsPointerStart(event)) {
      return;
    }

    this._updatePointerState(event);
    this._setPointerRecord(event.pointerId, event);
    this._state.isPressed = true;

    if (typeof this.target.setPointerCapture === "function") {
      try {
        this.target.setPointerCapture(event.pointerId);
      } catch {
        // Ignore browsers that reject capture for non-active pointers.
      }
    }

    if (this._activePointers.size === 1) {
      this._primarySession = this._createPrimarySession(event);
    } else if (this._activePointers.size === 2) {
      this._promoteToPinch(event);
    } else if (this._primarySession) {
      this._primarySession.suppressClick = true;
    }

    this._requestFrame();
  }

  _handlePointerMove(event) {
    if (this._destroyed) {
      return;
    }

    const pointer = this._activePointers.get(event.pointerId);
    if (!pointer) {
      return;
    }

    pointer.x = event.clientX;
    pointer.y = event.clientY;
    this._updatePointerState(event);

    if (this._activePointers.size >= 2) {
      this._handlePinchMove(event);
      this._syncPointerPrevToCurrent();
      this._requestFrame();
      return;
    }

    if (
      !this._primarySession ||
      this._primarySession.pointerId !== event.pointerId
    ) {
      this._primarySession = this._createSessionFromPointer(pointer, event);
    }

    this._handlePrimaryMove(event, pointer);
    pointer.prevX = pointer.x;
    pointer.prevY = pointer.y;
    this._requestFrame();
  }

  _handlePointerUp(event) {
    this._finalizePointer(event, false);
  }

  _handlePointerCancel(event) {
    this._finalizePointer(event, true);
  }

  _finalizePointer(event, cancelled) {
    if (this._destroyed) {
      return;
    }

    const pointer = this._activePointers.get(event.pointerId);
    if (!pointer) {
      return;
    }

    this._updatePointerState(event);

    const session = this._primarySession;
    const endingPrimary = session && session.pointerId === event.pointerId;
    const wasPinching = this._activePointers.size >= 2;
    this._state.isPressed = this._activePointers.size > 1;

    if (endingPrimary) {
      const totalX = event.clientX - session.startX;
      const totalY = event.clientY - session.startY;
      const totalDistance = getDistance(totalX, totalY);
      const duration = getEventTime(event) - session.startTime;

      if (session.dragEmitting) {
        this._emit("dragEnd", event, {
          dx: 0,
          dy: 0,
          totalX,
          totalY,
        });
      }

      this._handleTapRecognition(
        event,
        session,
        totalDistance,
        duration,
        cancelled
      );
    }

    this._activePointers.delete(event.pointerId);

    if (typeof this.target.releasePointerCapture === "function") {
      try {
        this.target.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore browsers that auto-release capture.
      }
    }

    if (wasPinching && this._activePointers.size < 2) {
      this._state.pinching = false;
      this._state.dragging = false;
      this._syncPointerPrevToCurrent();
      this._primarySession = this._seedSessionFromRemainingPointer(event);
    } else if (this._activePointers.size === 0) {
      this._state.pinching = false;
      this._state.dragging = false;
      this._primarySession = null;
    } else if (endingPrimary) {
      this._primarySession = this._seedSessionFromRemainingPointer(event);
      this._state.dragging = false;
    }

    this._state.isPressed = this._activePointers.size > 0;
    this._requestFrame();
  }

  _handleWheelZoom(event) {
    if (!this._zoomFeature?.options.wheel || this._destroyed) {
      return;
    }

    if (event.cancelable) {
      event.preventDefault();
    }

    this._state.pointerX = event.clientX;
    this._state.pointerY = event.clientY;

    const factor = Math.exp(-event.deltaY * 0.001);
    this._target.zoom = clampZoom(
      this._target.zoom * factor,
      this._zoomFeature.options
    );
    this._requestFrame();
  }

  _handlePrimaryMove(event, pointer) {
    const session = this._primarySession;
    const dx = pointer.x - pointer.prevX;
    const dy = pointer.y - pointer.prevY;
    const totalX = pointer.x - session.startX;
    const totalY = pointer.y - session.startY;
    const totalDistance = getDistance(totalX, totalY);
    const motionThreshold = this._getMotionThreshold();

    if (
      this._canEmitDrag() &&
      !session.dragEmitting &&
      totalDistance >= motionThreshold
    ) {
      session.dragEmitting = true;
      this._state.dragging = true;
      this._emit("dragStart", event, {
        dx,
        dy,
        totalX,
        totalY,
      });
    }

    if (session.dragEmitting) {
      this._state.dragging = true;
      this._emit("dragMove", event, {
        dx,
        dy,
        totalX,
        totalY,
      });
    } else if (
      this._hasSinglePointerMotion() &&
      totalDistance >= motionThreshold
    ) {
      this._state.dragging = true;
    }

    if (this._panFeature) {
      applyPanDelta(this._target, dx, dy, this._panFeature.options.axis);
    } else if (this._rotateFeature) {
      this._target.angle += this._measureSinglePointerRotation(pointer);
    }

    if (
      (this._panFeature || this._rotateFeature) &&
      event.pointerType !== "mouse"
    ) {
      if (event.cancelable) {
        event.preventDefault();
      }
    }

    session.lastX = pointer.x;
    session.lastY = pointer.y;
  }

  _handlePinchMove(event) {
    const points = getPrimaryPinchPoints(this._activePointers);
    if (points.length < 2) {
      return;
    }

    const metrics = measurePinch(points[0], points[1]);
    this._state.pinching = true;
    this._state.dragging = false;

    if (this._panFeature) {
      applyPanDelta(
        this._target,
        metrics.panDelta.x,
        metrics.panDelta.y,
        this._panFeature.options.axis
      );
    }

    if (this._rotateFeature) {
      this._target.angle += metrics.angleDelta;
    }

    if (this._zoomFeature?.options.pinch) {
      this._target.zoom = clampZoom(
        this._target.zoom * metrics.zoomFactor,
        this._zoomFeature.options
      );
    }

    if (event.cancelable) {
      event.preventDefault();
    }
  }

  _handleTapRecognition(event, session, totalDistance, duration, cancelled) {
    if (
      cancelled ||
      session.suppressClick ||
      (session.pointerType === "pen" && event.button < 0)
    ) {
      return;
    }

    const button = normalizeButton(event);
    const clickOptions = this._clickFeature?.options;
    const doubleOptions = this._doubleClickFeature?.options;
    const clickAllowed =
      clickOptions &&
      matchesButton(button, clickOptions.button) &&
      totalDistance <= clickOptions.maxDistance &&
      duration <= clickOptions.maxDelay;
    const doubleAllowed =
      doubleOptions &&
      matchesButton(button, doubleOptions.button) &&
      totalDistance <= doubleOptions.maxDistance;

    if (!clickAllowed && !doubleAllowed) {
      return;
    }

    const payload = this._buildPayload(event, {
      type: "click",
      dx: 0,
      dy: 0,
      totalX: 0,
      totalY: 0,
    });

    if (doubleAllowed) {
      const now = getEventTime(event);
      const lastTap = this._lastTap;
      const isDouble =
        lastTap &&
        lastTap.button === button &&
        now - lastTap.time <= doubleOptions.delay &&
        getDistance(payload.x - lastTap.x, payload.y - lastTap.y) <=
          doubleOptions.maxDistance;

      if (isDouble) {
        this._clearPendingClick();
        this._lastTap = null;
        this._emit("doubleClick", event, {
          dx: 0,
          dy: 0,
          totalX: 0,
          totalY: 0,
        });
        return;
      }

      this._lastTap = {
        x: payload.x,
        y: payload.y,
        time: now,
        button,
      };

      if (clickAllowed) {
        this._scheduleClick(event, payload, doubleOptions.delay);
      }
      return;
    }

    if (clickAllowed) {
      this._state.lastClickAt = getNow(this._window);
      this._emit("click", event, {
        dx: 0,
        dy: 0,
        totalX: 0,
        totalY: 0,
      });
    }
  }

  _scheduleClick(event, payload, delay) {
    this._clearPendingClick();
    const timer = this._window.setTimeout(() => {
      this._pendingClick = null;
      const now = getNow(this._window);
      this._state.lastClickAt = now;
      payload.state.lastClickAt = now;
      this._emitter.emit("click", payload);
    }, delay);

    this._pendingClick = {
      timer,
      payload,
      originalEvent: event,
    };
  }

  _clearPendingClick() {
    if (!this._pendingClick) {
      return;
    }

    this._window.clearTimeout(this._pendingClick.timer);
    this._pendingClick = null;
  }

  _tick() {
    this._rafId = 0;

    if (this._destroyed) {
      return;
    }

    const animating = this._advanceTransform();
    this._applyOutputs();

    if (animating || this._state.dragging || this._state.pinching) {
      this._requestFrame();
    }
  }

  _advanceTransform() {
    const panDamping =
      this._animationOverride?.pan ?? this._panFeature?.options.damping ?? 1;
    const rotateDamping =
      this._animationOverride?.rotate ??
      this._rotateFeature?.options.damping ??
      1;
    const zoomDamping =
      this._animationOverride?.zoom ?? this._zoomFeature?.options.damping ?? 1;

    const xAnimating = stepToward(this._current, this._target, "x", panDamping);
    const yAnimating = stepToward(this._current, this._target, "y", panDamping);
    const angleAnimating = stepToward(
      this._current,
      this._target,
      "angle",
      rotateDamping
    );
    const zoomAnimating = stepToward(
      this._current,
      this._target,
      "zoom",
      zoomDamping
    );

    const animating =
      xAnimating || yAnimating || angleAnimating || zoomAnimating;
    if (!animating) {
      this._animationOverride = null;
    }

    return animating;
  }

  _applyOutputs() {
    if (this._cssVarsFeatures.length === 0) {
      return;
    }

    const angleDeg = `${(this._current.angle * 180) / Math.PI}deg`;
    for (const feature of this._cssVarsFeatures) {
      const { x, y, zoom, angle } = feature.options;
      this.target.style.setProperty(x, `${this._current.x}px`);
      this.target.style.setProperty(y, `${this._current.y}px`);
      this.target.style.setProperty(zoom, `${this._current.zoom}`);
      this.target.style.setProperty(angle, angleDeg);
    }

    if (!this._managedCssVarsFeature) {
      return;
    }

    const options = this._managedCssVarsFeature.options;
    if (shouldManageTransform(this, options)) {
      this.target.style.transform = joinTransforms(
        this._managedStyleRestore?.transformBase,
        buildTransformExpression(options)
      );
    }
    if (shouldManageCursor(this, options)) {
      this.target.style.cursor = this._state.dragging ? "grabbing" : "grab";
    }
    if (options.draggingAttr) {
      setAttribute(
        this.target,
        "data-pa-dragging",
        this._state.dragging ? "true" : "false"
      );
    }
  }

  _requestFrame() {
    if (this._destroyed || this._rafId) {
      return;
    }

    this._rafId = requestFrame(this._onFrame, this._window);
  }

  _updatePointerState(event) {
    this._state.pointerX = event.clientX;
    this._state.pointerY = event.clientY;
  }

  _setPointerRecord(pointerId, event) {
    this._activePointers.set(pointerId, {
      pointerId,
      pointerType: event.pointerType,
      button: normalizeButton(event),
      x: event.clientX,
      y: event.clientY,
      prevX: event.clientX,
      prevY: event.clientY,
    });
  }

  _syncPointerPrevToCurrent() {
    for (const pointer of this._activePointers.values()) {
      pointer.prevX = pointer.x;
      pointer.prevY = pointer.y;
    }
  }

  _acceptsPointerStart(event) {
    if (event.pointerType === "mouse" && event.button < 0) {
      return false;
    }

    const needsPrimaryButton =
      this._dragFeature ||
      this._clickFeature ||
      this._doubleClickFeature ||
      this._panFeature ||
      this._rotateFeature;

    if (!needsPrimaryButton || event.pointerType !== "mouse") {
      return true;
    }

    const button = normalizeButton(event);
    return (
      matchesConfiguredButton(this._dragFeature, button) ||
      matchesConfiguredButton(this._clickFeature, button) ||
      matchesConfiguredButton(this._doubleClickFeature, button) ||
      (!this._dragFeature &&
        !this._clickFeature &&
        !this._doubleClickFeature &&
        button === 0)
    );
  }

  _createPrimarySession(event) {
    return {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      button: normalizeButton(event),
      startX: event.clientX,
      startY: event.clientY,
      startTime: getEventTime(event),
      lastX: event.clientX,
      lastY: event.clientY,
      dragEmitting: false,
      suppressClick: false,
    };
  }

  _createSessionFromPointer(pointer, event) {
    return {
      pointerId: pointer.pointerId,
      pointerType: pointer.pointerType,
      button: pointer.button,
      startX: pointer.x,
      startY: pointer.y,
      startTime: getEventTime(event),
      lastX: pointer.x,
      lastY: pointer.y,
      dragEmitting: false,
      suppressClick: true,
    };
  }

  _seedSessionFromRemainingPointer(event) {
    const remaining = this._activePointers.values().next().value;
    if (!remaining) {
      return null;
    }
    return this._createSessionFromPointer(remaining, event);
  }

  _promoteToPinch(event) {
    if (this._primarySession?.dragEmitting) {
      this._emit("dragEnd", event, {
        dx: 0,
        dy: 0,
        totalX: 0,
        totalY: 0,
      });
    }

    if (this._primarySession) {
      this._primarySession.suppressClick = true;
    }

    this._state.dragging = false;
    this._state.pinching = true;
    this._syncPointerPrevToCurrent();
  }

  _measureSinglePointerRotation(pointer) {
    const rect = this.target.getBoundingClientRect();
    const centerX = rect.left + rect.width * 0.5;
    const centerY = rect.top + rect.height * 0.5;
    const prevX = pointer.prevX - centerX;
    const prevY = pointer.prevY - centerY;
    const nextX = pointer.x - centerX;
    const nextY = pointer.y - centerY;
    const dot = prevX * nextX + prevY * nextY;
    const cross = prevX * nextY - prevY * nextX;
    return Math.atan2(cross, dot);
  }

  _getMotionThreshold() {
    if (this._dragFeature) {
      return this._dragFeature.options.threshold;
    }
    return 0;
  }

  _canEmitDrag() {
    return Boolean(this._dragFeature);
  }

  _hasSinglePointerMotion() {
    return Boolean(
      this._dragFeature || this._panFeature || this._rotateFeature
    );
  }

  _emit(type, originalEvent, data) {
    this._emitter.emit(
      type,
      this._buildPayload(originalEvent, { type, ...data })
    );
  }

  _buildPayload(originalEvent, data) {
    return {
      type: data.type,
      target: this.target,
      controller: this,
      state: this.getState(),
      x: this._state.pointerX,
      y: this._state.pointerY,
      originalEvent,
      ...data,
    };
  }

  _restoreManagedStyles() {
    if (!this._managedStyleRestore) {
      return;
    }

    if (this._managedStyleRestore.touchAction !== null) {
      this.target.style.touchAction = this._managedStyleRestore.touchAction;
    }
    if (this._managedStyleRestore.cursor !== null) {
      this.target.style.cursor = this._managedStyleRestore.cursor;
    }
    if (this._managedStyleRestore.transform !== null) {
      this.target.style.transform = this._managedStyleRestore.transform;
    }
    if (this._managedStyleRestore.hadDraggingAttr) {
      setAttribute(
        this.target,
        "data-pa-dragging",
        this._managedStyleRestore.draggingAttrValue ?? ""
      );
    } else {
      removeAttribute(this.target, "data-pa-dragging");
    }

    this._managedStyleRestore = null;
  }
}

export class ControllerGroup {
  constructor(targets, features = []) {
    this._controllers = targets.map(
      (target) => new Controller(target, features)
    );
    this.targets = this._controllers.map((controller) => controller.target);
    this.size = this._controllers.length;
    this._byTarget = new Map(
      this._controllers.map((controller) => [controller.target, controller])
    );
    this._emitter = new EventEmitter();
    this._forwardUnsubscribers = [];

    for (const controller of this._controllers) {
      for (const type of EVENT_TYPES) {
        this._forwardUnsubscribers.push(
          controller.on(type, (payload) => {
            this._emitter.emit(type, {
              ...payload,
              controller,
            });
          })
        );
      }
    }

    this._bindPublicMethods();
  }

  _bindPublicMethods() {
    this.get = this.get.bind(this);
    this.getState = this.getState.bind(this);
    this.setState = this.setState.bind(this);
    this.reset = this.reset.bind(this);
    this.resetAll = this.resetAll.bind(this);
    this.forEach = this.forEach.bind(this);
    this.on = this.on.bind(this);
    this.off = this.off.bind(this);
    this.destroy = this.destroy.bind(this);
  }

  get(targetOrIndex) {
    if (typeof targetOrIndex === "number") {
      return this._controllers[targetOrIndex];
    }
    if (isElement(targetOrIndex)) {
      return this._byTarget.get(targetOrIndex);
    }
    return undefined;
  }

  getState(targetOrIndex) {
    if (typeof targetOrIndex === "undefined") {
      return this._controllers.map((controller) => controller.getState());
    }

    return this.get(targetOrIndex)?.getState();
  }

  setState(patch = {}, options = {}) {
    this._controllers.forEach((controller) =>
      controller.setState(patch, options)
    );
    return this;
  }

  reset(targetOrPayload, next = {}, options = {}) {
    const controller = resolveGroupControllerTarget(this, targetOrPayload);
    if (!controller) {
      if (typeof targetOrPayload === "undefined") {
        return this;
      }

      throw new TypeError(
        "ControllerGroup.reset() requires a target, index, controller, or gesture event payload. Use resetAll() to reset every target."
      );
    }

    controller.reset(next, options);
    return this;
  }

  resetAll(next = {}, options = {}) {
    this._controllers.forEach((controller) => controller.reset(next, options));
    return this;
  }

  forEach(fn) {
    this._controllers.forEach((controller, index) => {
      fn(controller, controller.target, index);
    });
    return this;
  }

  on(type, handler) {
    return this._emitter.on(type, handler);
  }

  off(type, handler) {
    this._emitter.off(type, handler);
    return this;
  }

  destroy() {
    for (const unsubscribe of this._forwardUnsubscribers.splice(0)) {
      unsubscribe();
    }
    for (const controller of this._controllers) {
      controller.destroy();
    }
    this._emitter.clear();
  }
}

export function drag(options = {}) {
  return createFeature("drag", {
    button: 0,
    threshold: 4,
    ...options,
  });
}

export function click(options = {}) {
  return createFeature("click", {
    button: 0,
    maxDistance: 6,
    maxDelay: 250,
    ...options,
  });
}

export function doubleClick(options = {}) {
  return createFeature("doubleClick", {
    button: 0,
    delay: 250,
    maxDistance: 6,
    ...options,
  });
}

export function pan(options = {}) {
  return createFeature("pan", {
    axis: "both",
    damping: 0.2,
    ...options,
  });
}

export function rotate(options = {}) {
  return createFeature("rotate", {
    damping: 0.2,
    ...options,
  });
}

export function zoom(options = {}) {
  return createFeature("zoom", {
    min: 0.1,
    max: 10,
    damping: 0.2,
    wheel: true,
    pinch: true,
    ...options,
  });
}

export function cssVars(options = {}) {
  return createFeature("cssVars", {
    x: "--x",
    y: "--y",
    zoom: "--zoom",
    angle: "--angle",
    transform: "auto",
    cursor: "auto",
    touchAction: "auto",
    draggingAttr: true,
    ...options,
  });
}

export function gesture(target, ...features) {
  const targets = resolveTargets(target);
  if (targets.length === 0) {
    throw new Error("gesture() target matched no elements.");
  }

  if (targets.length === 1) {
    return new Controller(targets[0], features);
  }

  return new ControllerGroup(targets, features);
}

gesture.one = function gestureOne(target, ...features) {
  const targets = resolveTargets(target);
  if (targets.length !== 1) {
    throw new Error("gesture.one() requires exactly one target.");
  }

  return new Controller(targets[0], features);
};

gesture.all = function gestureAll(target, ...features) {
  const targets = resolveTargets(target);
  if (targets.length === 0) {
    throw new Error("gesture.all() target matched no elements.");
  }

  return new ControllerGroup(targets, features);
};

export default gesture;

function createFeature(type, options) {
  return {
    [FEATURE_TOKEN]: true,
    type,
    options,
  };
}

function normalizeFeatureSet(features) {
  const featureSet = {
    drag: [],
    click: [],
    doubleClick: [],
    pan: [],
    rotate: [],
    zoom: [],
    cssVars: [],
  };

  for (const feature of features) {
    if (!feature || feature[FEATURE_TOKEN] !== true) {
      throw new TypeError("gesture() received an invalid feature.");
    }

    if (!featureSet[feature.type]) {
      throw new TypeError(`Unsupported feature: ${feature.type}`);
    }

    featureSet[feature.type].push(feature);
  }

  return featureSet;
}

function pickLastFeature(list) {
  return list.length > 0 ? list[list.length - 1] : null;
}

function applyTransformPatch(targetTransform, patch, zoomFeature) {
  if (isFiniteNumber(patch.x)) {
    targetTransform.x = patch.x;
  }
  if (isFiniteNumber(patch.y)) {
    targetTransform.y = patch.y;
  }
  if (isFiniteNumber(patch.angle)) {
    targetTransform.angle = patch.angle;
  }
  if (isFiniteNumber(patch.zoom)) {
    targetTransform.zoom = clampZoom(
      patch.zoom,
      zoomFeature?.options ?? { min: -Infinity, max: Infinity }
    );
  }
}

function buildTransformExpression(options) {
  return `translate(var(${options.x}, 0px), var(${options.y}, 0px)) rotate(var(${options.angle}, 0deg)) scale(var(${options.zoom}, 1))`;
}

function readComputedTransform(target, scope) {
  const getter =
    target?.ownerDocument?.defaultView?.getComputedStyle ||
    scope?.getComputedStyle ||
    globalThis.getComputedStyle;

  if (typeof getter !== "function") {
    return "";
  }

  const value = getter(target).transform;
  if (!value || value === "none") {
    return "";
  }
  return value;
}

function joinTransforms(base, gestureTransform) {
  if (!base) {
    return gestureTransform;
  }
  return `${base} ${gestureTransform}`;
}

function createAnimationOverride(value) {
  if (value == null) {
    return null;
  }

  if (isFiniteNumber(value)) {
    const normalized = normalizeDamping(value);
    return {
      pan: normalized,
      rotate: normalized,
      zoom: normalized,
    };
  }

  if (typeof value === "object") {
    return {
      pan: value.pan == null ? undefined : normalizeDamping(value.pan),
      rotate: value.rotate == null ? undefined : normalizeDamping(value.rotate),
      zoom: value.zoom == null ? undefined : normalizeDamping(value.zoom),
    };
  }

  return null;
}

function createStateSnapshot(transform, state) {
  return {
    x: transform.x,
    y: transform.y,
    zoom: transform.zoom,
    angle: transform.angle,
    dragging: state.dragging,
    pinching: state.pinching,
    isPressed: state.isPressed,
    lastClickAt: state.lastClickAt,
    pointerX: state.pointerX,
    pointerY: state.pointerY,
  };
}

function applyPanDelta(transform, dx, dy, axis) {
  if (axis === "x") {
    transform.x += dx;
    return;
  }
  if (axis === "y") {
    transform.y += dy;
    return;
  }
  transform.x += dx;
  transform.y += dy;
}

function measurePinch(a, b) {
  const prevCenter = {
    x: (a.prevX + b.prevX) * 0.5,
    y: (a.prevY + b.prevY) * 0.5,
  };
  const currentCenter = {
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
  };
  const prevVector = {
    x: b.prevX - a.prevX,
    y: b.prevY - a.prevY,
  };
  const currentVector = {
    x: b.x - a.x,
    y: b.y - a.y,
  };

  const prevDistance = getDistance(prevVector.x, prevVector.y);
  const currentDistance = getDistance(currentVector.x, currentVector.y);
  const prevAngle = Math.atan2(prevVector.y, prevVector.x);
  const currentAngle = Math.atan2(currentVector.y, currentVector.x);

  return {
    panDelta: {
      x: currentCenter.x - prevCenter.x,
      y: currentCenter.y - prevCenter.y,
    },
    zoomFactor: prevDistance > EPSILON ? currentDistance / prevDistance : 1,
    angleDelta: normalizeAngleDelta(currentAngle - prevAngle),
  };
}

function getPrimaryPinchPoints(pointerMap) {
  return Array.from(pointerMap.values()).slice(0, 2);
}

function stepToward(current, target, key, damping) {
  const safeDamping = normalizeDamping(damping);
  const delta = target[key] - current[key];

  if (Math.abs(delta) <= EPSILON) {
    current[key] = target[key];
    return false;
  }

  current[key] += delta * safeDamping;
  if (Math.abs(target[key] - current[key]) <= EPSILON) {
    current[key] = target[key];
  }
  return true;
}

function normalizeDamping(value) {
  if (!isFiniteNumber(value)) {
    return 1;
  }
  if (value <= 0) {
    return 1;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function clampZoom(value, options) {
  return clamp(value, options.min, options.max);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function getDistance(dx, dy) {
  return Math.hypot(dx, dy);
}

function normalizeAngleDelta(value) {
  if (value > Math.PI) {
    return value - Math.PI * 2;
  }
  if (value < -Math.PI) {
    return value + Math.PI * 2;
  }
  return value;
}

function matchesConfiguredButton(feature, button) {
  if (!feature) {
    return false;
  }
  return matchesButton(button, feature.options.button);
}

function matchesButton(button, expected) {
  return expected == null || button === expected;
}

function normalizeButton(event) {
  if (typeof event.button === "number" && event.button >= 0) {
    return event.button;
  }
  return 0;
}

function getEventTime(event) {
  if (typeof event.timeStamp === "number" && Number.isFinite(event.timeStamp)) {
    return event.timeStamp;
  }
  return Date.now();
}

function getNow(scope) {
  if (typeof scope?.performance?.now === "function") {
    return scope.performance.now();
  }
  return Date.now();
}

function resolveTargets(target) {
  if (typeof target === "string") {
    if (typeof document === "undefined") {
      throw new Error("Selector targets require a browser document.");
    }
    return Array.from(document.querySelectorAll(target));
  }

  if (isElement(target)) {
    return [target];
  }

  if (Array.isArray(target)) {
    return validateElementCollection(target);
  }

  if (isCollectionLike(target)) {
    return validateElementCollection(Array.from(target));
  }

  throw new TypeError(
    "Target must be an HTMLElement, selector string, NodeList, or array of elements."
  );
}

function validateElementCollection(collection) {
  if (collection.some((item) => !isElement(item))) {
    throw new TypeError("Target collection contains a non-element value.");
  }
  return collection;
}

function looksLikeGesturePayload(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.type === "string" &&
      "target" in value &&
      "controller" in value
  );
}

function resolveGroupControllerTarget(group, value) {
  if (looksLikeGesturePayload(value)) {
    return value.controller;
  }

  if (value instanceof Controller) {
    return group._byTarget.get(value.target) === value ? value : undefined;
  }

  if (typeof value === "number" || isElement(value)) {
    return group.get(value);
  }

  return undefined;
}

function shouldManageTransform(controller, options) {
  return resolveAutoOption(
    options.transform,
    Boolean(
      controller._panFeature ||
        controller._rotateFeature ||
        controller._zoomFeature
    )
  );
}

function shouldManageCursor(controller, options) {
  return resolveAutoOption(
    options.cursor,
    Boolean(controller._dragFeature || controller._panFeature)
  );
}

function shouldManageTouchAction(controller, options) {
  return resolveAutoOption(
    options.touchAction,
    Boolean(
      controller._dragFeature ||
        controller._panFeature ||
        controller._rotateFeature ||
        controller._zoomFeature
    )
  );
}

function resolveAutoOption(value, autoResult) {
  if (value === true) {
    return true;
  }
  if (value === "auto") {
    return autoResult;
  }
  return false;
}

function hasAttribute(target, name) {
  if (typeof target.hasAttribute === "function") {
    return target.hasAttribute(name);
  }
  return Boolean(target._paGestureAttrs?.has(name));
}

function getAttribute(target, name) {
  if (typeof target.getAttribute === "function") {
    return target.getAttribute(name);
  }
  return target._paGestureAttrs?.get(name) ?? null;
}

function setAttribute(target, name, value) {
  if (typeof target.setAttribute === "function") {
    target.setAttribute(name, value);
    return;
  }
  if (!target._paGestureAttrs) {
    target._paGestureAttrs = new Map();
  }
  target._paGestureAttrs.set(name, value);
}

function removeAttribute(target, name) {
  if (typeof target.removeAttribute === "function") {
    target.removeAttribute(name);
    return;
  }
  target._paGestureAttrs?.delete(name);
}

function isCollectionLike(value) {
  if (!value || typeof value === "string") {
    return false;
  }
  if (typeof value[Symbol.iterator] === "function") {
    return true;
  }
  return typeof value.length === "number" && typeof value.item === "function";
}

function isElement(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      value.nodeType === 1 &&
      typeof value.nodeName === "string" &&
      typeof value.addEventListener === "function"
  );
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function ensureNotDestroyed(controller) {
  if (controller._destroyed) {
    throw new Error("This controller has already been destroyed.");
  }
}

function getWindow(target) {
  return target?.ownerDocument?.defaultView || globalThis.window || globalThis;
}

function requestFrame(callback, scope) {
  if (typeof scope.requestAnimationFrame === "function") {
    return scope.requestAnimationFrame(callback);
  }
  return scope.setTimeout(callback, 16);
}

function cancelFrame(id, scope) {
  if (typeof scope.cancelAnimationFrame === "function") {
    scope.cancelAnimationFrame(id);
    return;
  }
  scope.clearTimeout(id);
}
