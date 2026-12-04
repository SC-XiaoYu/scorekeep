'use strict';

const time = require('../../core/time');

Component({
  options: { addGlobalClass: true },
  properties: {
    month: { type: String, value: '' },
    days: { type: Array, value: [] },
    totalScore: { type: Number, value: 0 },
    totalRooms: { type: Number, value: 0 }
  },
  data: {
    monthText: '',
    cells: [],
    weekdays: ['一', '二', '三', '四', '五', '六', '日'],
    totalScoreText: '0',
    totalScoreClass: 'zero'
  },
  observers: {
    'month, days': function () {
      this.build();
    }
  },
  lifetimes: {
    attached() {
      this.build();
    }
  },
  methods: {
    build() {
      const month = this.data.month || time.currentMonth(Date.now());
      const parts = month.split('-');
      const daysMap = {};
      for (const d of this.data.days || []) daysMap[d.date] = d;
      const first = time.firstWeekday(month);
      const total = time.daysInMonth(month);
      const today = time.shanghaiDate(Date.now());
      const cells = [];
      for (let i = 1; i < first; i++) cells.push({ key: 'e' + i, empty: true });
      for (let d = 1; d <= total; d++) {
        const date = `${month}-${time.pad(d)}`;
        const info = daysMap[date];
        const score = info ? Number(info.score) || 0 : null;
        cells.push({
          key: date,
          date,
          day: d,
          hasData: !!info,
          rooms: info ? info.rooms : 0,
          scoreText: info ? (score > 0 ? '+' + score : String(score)) : '',
          scoreClass: score === null ? '' : score > 0 ? 'pos' : score < 0 ? 'neg' : 'zero',
          isToday: date === today,
          future: date > today
        });
      }
      const totalScore = Number(this.data.totalScore) || 0;
      this.setData({
        cells,
        monthText: `${parts[0]} 年 ${Number(parts[1])} 月`,
        totalScoreText: totalScore > 0 ? '+' + totalScore : String(totalScore),
        totalScoreClass: totalScore > 0 ? 'pos' : totalScore < 0 ? 'neg' : 'zero'
      });
    },
    onPrev() {
      this.triggerEvent('monthChange', { delta: -1 });
    },
    onNext() {
      this.triggerEvent('monthChange', { delta: 1 });
    },
    onDay(e) {
      const cell = e.currentTarget.dataset.cell;
      if (!cell || cell.empty || cell.future) return;
      this.triggerEvent('dayTap', { date: cell.date, hasData: cell.hasData });
    }
  }
});
