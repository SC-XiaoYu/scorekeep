'use strict';

Component({
  options: { addGlobalClass: true, multipleSlots: true },
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' },
    maxHeight: { type: String, value: '62vh' },
    maskClosable: { type: Boolean, value: true }
  },
  methods: {
    noop() {},
    onMask() {
      if (this.data.maskClosable) this.triggerEvent('close');
    },
    onClose() {
      this.triggerEvent('close');
    }
  }
});
