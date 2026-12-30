// Live semantic DOM accessibility & IME mirror synchronized from HemoUI A11yDelta packets.
// Keeps screen readers, ARIA roles/states, focus traversal, and native CJK/dead-key IME
// candidate positioning aligned 1:1 with the retained hemoui_core arena.

import {
  A11Y_FOCUS_CHANGED,
  A11Y_REMOVE,
  A11Y_ROLE_BUTTON,
  A11Y_ROLE_DIALOG,
  A11Y_ROLE_GROUP,
  A11Y_ROLE_IMAGE,
  A11Y_ROLE_LABEL,
  A11Y_ROLE_SCROLL_AREA,
  A11Y_ROLE_TEXT_INPUT,
  A11Y_ROLE_WINDOW,
  A11Y_UPSERT,
  NODE_NONE_INDEX,
} from "./hemoui-wire.js";

function nodeKey(id) {
  return `${id.index >>> 0}:${id.generation >>> 0}`;
}

function createElementForRole(doc, role) {
  switch (role) {
    case A11Y_ROLE_BUTTON: {
      const el = doc.createElement("button");
      el.setAttribute("type", "button");
      return el;
    }
    case A11Y_ROLE_TEXT_INPUT: {
      const el = doc.createElement("input");
      el.setAttribute("type", "text");
      el.setAttribute("autocomplete", "off");
      return el;
    }
    case A11Y_ROLE_DIALOG: {
      const el = doc.createElement("div");
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      return el;
    }
    case A11Y_ROLE_LABEL: {
      const el = doc.createElement("span");
      el.setAttribute("role", "note");
      return el;
    }
    case A11Y_ROLE_SCROLL_AREA: {
      const el = doc.createElement("div");
      el.setAttribute("role", "region");
      return el;
    }
    case A11Y_ROLE_GROUP: {
      const el = doc.createElement("div");
      el.setAttribute("role", "group");
      return el;
    }
    case A11Y_ROLE_IMAGE: {
      const el = doc.createElement("span");
      el.setAttribute("role", "img");
      return el;
    }
    case A11Y_ROLE_WINDOW:
    default: {
      const el = doc.createElement("div");
      el.setAttribute("role", "region");
      return el;
    }
  }
}

export class DomA11yMirror {
  constructor(container, options = {}) {
    this.doc = options.document ?? container.ownerDocument;
    this.container = container;
    this.nodes = new Map();
    this.focusedKey = null;

    this.root = this.doc.createElement("div");
    this.root.setAttribute("data-hemoui-a11y", "root");
    this.root.setAttribute("role", "application");
    this.root.setAttribute("aria-label", options.appLabel ?? "HemoUI application");
    this.root.style.position = "absolute";
    this.root.style.inset = "0";
    this.root.style.overflow = "hidden";
    this.root.style.pointerEvents = "none";
    this.root.style.opacity = "0";
    container.appendChild(this.root);

    // Hidden positioned IME input proxy synced with HostCmd.SetImeArea.
    this.imeInput = this.doc.createElement("input");
    this.imeInput.setAttribute("type", "text");
    this.imeInput.setAttribute("data-hemoui-ime", "true");
    this.imeInput.setAttribute("aria-hidden", "true");
    this.imeInput.setAttribute("tabindex", "-1");
    this.imeInput.style.position = "absolute";
    this.imeInput.style.left = "0px";
    this.imeInput.style.top = "0px";
    this.imeInput.style.width = "1px";
    this.imeInput.style.height = "1px";
    this.imeInput.style.opacity = "0";
    this.imeInput.style.pointerEvents = "none";
    this.imeInput.style.border = "0";
    this.imeInput.style.padding = "0";
    container.appendChild(this.imeInput);
  }

  clear() {
    for (const entry of this.nodes.values()) {
      if (entry.el.parentNode) {
        entry.el.parentNode.removeChild(entry.el);
      }
    }
    this.nodes.clear();
    this.focusedKey = null;
  }

  applyFrame(packet) {
    if (packet.header.fullA11yReset) {
      this.clear();
    }

    const deltas = packet.a11yDeltas;
    for (let i = 0; i < deltas.length; i++) {
      const d = deltas[i];
      if (d.tag === A11Y_UPSERT) {
        this._upsert(d.node);
      } else if (d.tag === A11Y_REMOVE) {
        this._remove(d.id);
      } else if (d.tag === A11Y_FOCUS_CHANGED) {
        this._setFocus(d.id);
      }
    }
  }

  _upsert(node) {
    const key = nodeKey(node.id);
    let entry = this.nodes.get(key);
    if (!entry || entry.role !== node.role) {
      if (entry && entry.el.parentNode) {
        entry.el.parentNode.removeChild(entry.el);
      }
      const el = createElementForRole(this.doc, node.role);
      el.setAttribute("data-hemoui-node", key);
      el.style.position = "absolute";
      el.style.pointerEvents = "none";
      this.root.appendChild(el);
      entry = { el, role: node.role, node };
      this.nodes.set(key, entry);
    }

    entry.node = node;
    const el = entry.el;
    el.style.left = `${node.bounds.x}px`;
    el.style.top = `${node.bounds.y}px`;
    el.style.width = `${Math.max(0, node.bounds.w)}px`;
    el.style.height = `${Math.max(0, node.bounds.h)}px`;

    if (node.role === A11Y_ROLE_IMAGE) {
      if (node.name) {
        el.removeAttribute("aria-hidden");
        el.setAttribute("aria-label", node.name);
      } else {
        el.setAttribute("aria-hidden", "true");
        el.removeAttribute("aria-label");
      }
    } else if (node.name) {
      el.setAttribute("aria-label", node.name);
      if (node.role === A11Y_ROLE_BUTTON || node.role === A11Y_ROLE_LABEL) {
        el.textContent = node.name;
      }
    } else {
      el.removeAttribute("aria-label");
    }

    if (node.role === A11Y_ROLE_TEXT_INPUT) {
      if ("value" in el) {
        el.value = node.value ?? "";
      }
      el.setAttribute("aria-valuetext", node.value ?? "");
    }

    if (node.disabled) {
      el.setAttribute("aria-disabled", "true");
      if ("disabled" in el) el.disabled = true;
    } else {
      el.removeAttribute("aria-disabled");
      if ("disabled" in el) el.disabled = false;
    }

    if (node.focused) {
      el.setAttribute("data-focused", "true");
      this.focusedKey = key;
    } else {
      el.removeAttribute("data-focused");
    }
  }

  _remove(id) {
    const key = nodeKey(id);
    const entry = this.nodes.get(key);
    if (!entry) return;
    if (entry.el.parentNode) {
      entry.el.parentNode.removeChild(entry.el);
    }
    this.nodes.delete(key);
    if (this.focusedKey === key) {
      this.focusedKey = null;
    }
  }

  _setFocus(id) {
    if (this.focusedKey) {
      const prev = this.nodes.get(this.focusedKey);
      if (prev) prev.el.removeAttribute("data-focused");
    }
    if (id.index === NODE_NONE_INDEX) {
      this.focusedKey = null;
      return;
    }
    const key = nodeKey(id);
    this.focusedKey = key;
    const next = this.nodes.get(key);
    if (next) {
      next.el.setAttribute("data-focused", "true");
      if (next.role === A11Y_ROLE_TEXT_INPUT) {
        this.setImeArea(next.node.bounds);
      }
    }
  }

  setImeArea(rect) {
    if (!rect) return;
    this.imeInput.style.left = `${rect.x}px`;
    this.imeInput.style.top = `${rect.y}px`;
    this.imeInput.style.width = `${Math.max(1, rect.w)}px`;
    this.imeInput.style.height = `${Math.max(1, rect.h)}px`;
  }

  getNodeElement(id) {
    return this.nodes.get(nodeKey(id))?.el ?? null;
  }

  destroy() {
    this.clear();
    if (this.root.parentNode) this.root.parentNode.removeChild(this.root);
    if (this.imeInput.parentNode) this.imeInput.parentNode.removeChild(this.imeInput);
  }
}
