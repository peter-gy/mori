/** A projected four-dimensional cube sharing an editable transform with its matrix. @module */
import { scopeOf } from "koaning-vangle";

import * as Projection from "./projection.js";
import { registerTools } from "./reader-tools.js";

class TesseractFigure extends HTMLElement {
  #dispose;

  connectedCallback() {
    const scope = scopeOf(this);
    const abort = new AbortController();
    const { signal } = abort;
    let drag = null;
    const setTransform = (matrix) => {
      drag = null;
      scope.set("transform", matrix);
    };
    const rotate = (plane, angle) =>
      setTransform(
        Projection.turn(scope.peek("transform"), plane === "xw" ? 0 : 1, 3, angle),
      );
    const initial = Projection.turn(Projection.identity(), 0, 3, Math.PI / 6);
    if (!scope.peek("transform")) {
      scope.set("transform", initial);
    }
    this.innerHTML = `<div class="figure-grid"><div class="drawing">
      <canvas width="800" height="580" tabindex="0" aria-label="Projected tesseract. Arrow keys rotate the object."></canvas>
      <div class="legend"></div></div>
      <div class="matrix"><table><caption>Transformation matrix</caption><thead><tr><td></td></tr></thead><tbody></tbody></table>
      <button type="button">Reset to identity</button></div></div>`;
    const canvas = this.querySelector("canvas");
    const context = canvas.getContext("2d");
    context.scale(2, 2);
    const head = this.querySelector("thead tr");
    const body = this.querySelector("tbody");
    const inputs = [];
    for (const [row, name] of Projection.axes.entries()) {
      const key = document.createElement("span");
      key.textContent = name;
      key.style.color = Projection.colors[row];
      this.querySelector(".legend").append(key);
      const col = document.createElement("th");
      col.scope = "col";
      col.textContent = name;
      head.append(col);
      const tr = body.insertRow();
      const label = document.createElement("th");
      label.scope = "row";
      label.textContent = name;
      tr.append(label);
      for (const [column, from] of Projection.axes.entries()) {
        const input = document.createElement("input");
        input.type = "number";
        input.step = "any";
        input.min = "-10";
        input.max = "10";
        input.setAttribute("aria-label", name + " from " + from);
        tr.insertCell().append(input);
        input.addEventListener(
          "change",
          () => {
            const value = input.valueAsNumber;
            const transform = scope.peek("transform");
            if (!Number.isFinite(value) || !input.validity.valid) {
              input.value = String(Number(transform[row][column].toFixed(4)));
              return;
            }
            const next = transform.map((values) => [...values]);
            next[row][column] = value;
            setTransform(next);
          },
          { signal },
        );
        inputs.push(input);
      }
    }
    this.querySelector("button").addEventListener(
      "click",
      () => setTransform(Projection.identity()),
      { signal },
    );
    const stop = scope.effect((s) => {
      const matrix = s.get("transform");
      Projection.draw(context, matrix, s.get("camera") ?? 25);
      matrix.flat().forEach((v, i) => {
        inputs[i].value = String(Number(v.toFixed(4)));
      });
    });
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (drag || e.button !== 0) {
          return;
        }
        canvas.setPointerCapture(e.pointerId);
        drag = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          matrix: scope.peek("transform"),
        };
      },
      { signal },
    );
    canvas.addEventListener(
      "pointermove",
      (e) => {
        if (drag?.id !== e.pointerId) {
          return;
        }
        const matrix = Projection.turn(drag.matrix, 0, 3, (e.clientX - drag.x) / 100);
        scope.preview(
          "transform",
          Projection.turn(matrix, 1, 3, (drag.y - e.clientY) / 100),
        );
      },
      { signal },
    );
    canvas.addEventListener(
      "pointerup",
      (e) => {
        if (drag?.id !== e.pointerId) {
          return;
        }
        scope.commit("transform");
        drag = null;
      },
      { signal },
    );
    canvas.addEventListener(
      "lostpointercapture",
      (e) => {
        if (drag?.id !== e.pointerId) {
          return;
        }
        scope.revert("transform");
        drag = null;
      },
      { signal },
    );
    canvas.addEventListener(
      "keydown",
      (e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
          return;
        }
        e.preventDefault();
        const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
        const sign = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1;
        rotate(horizontal ? "xw" : "yw", (sign * Math.PI) / 36);
      },
      { signal },
    );
    if (this.id === "tesseract") {
      registerTools(scope, rotate, signal);
    }
    this.#dispose = () => {
      if (drag) {
        scope.revert("transform");
      }
      abort.abort();
      stop();
    };
  }
  disconnectedCallback() {
    this.#dispose?.();
  }
}

customElements.define("tesseract-figure", TesseractFigure);
