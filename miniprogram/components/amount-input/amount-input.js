'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    value: { type: Number, value: 0 },
    max: { type: Number, value: 999999 },
    focus: { type: Boolean, value: false }
  },
  data: {
    text: ''
  },
  observers: {
    value(v) {
      this.setData({ text: v ? String(v) : '' });
    }
  },
  methods: {
    emit(v) {
      const n = Math.max(0, Math.min(this.data.max, Math.floor(Number(v) || 0)));
      this.setData({ text: n ? String(n) : '' });
      this.triggerEvent('change', { value: n });
    },
    onInput(e) {
      const raw = String(e.detail.value || '').replace(/\D+/g, '').slice(0, 6);
      const n = raw ? Math.min(this.data.max, Number(raw)) : 0;
      this.setData({ text: n ? String(n) : '' });
      this.triggerEvent('change', { value: n });
      if (raw && Number(raw) > this.data.max) this.triggerEvent('exceed', { max: this.data.max });
    },
    onQuick(e) {
      const step = Number(e.currentTarget.dataset.step);
      this.emit((Number(this.data.text) || 0) + step);
    },
    onClear() {
      this.emit(0);
    }
  }
});
