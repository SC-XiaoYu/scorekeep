'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    content: { type: String, value: '' },
    confirmText: { type: String, value: '确认' },
    cancelText: { type: String, value: '取消' },
    showCancel: { type: Boolean, value: true },
    danger: { type: Boolean, value: false },
    maskClosable: { type: Boolean, value: false },
    emphasis: { type: Boolean, value: false },
    subContent: { type: String, value: '' },
    amountLabel: { type: String, value: '' },
    amountText: { type: String, value: '' }
  },
  methods: {
    noop() {},
    onMask() {
      if (this.data.maskClosable) this.triggerEvent('cancel');
    },
    onConfirm() {
      this.triggerEvent('confirm');
    },
    onCancel() {
      this.triggerEvent('cancel');
    }
  }
});
