// A stand-in HIDDevice: sendReport() hands the report to respond(), whose
// replies are dispatched as 'inputreport' events like WebHID does.

export const unhex = (text) => Uint8Array.from(text.replace(/\s+/g, '').match(/../g) ?? [], (b) => parseInt(b, 16));

export class FakeHID extends EventTarget {
  constructor({ vendorId, productId, collections, respond, reportId = 0 }) {
    super();
    Object.assign(this, { vendorId, productId, collections, respond, reportId, opened: false, sent: [], closed: false });
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
    this.closed = true;
  }

  async sendReport(reportId, data) {
    if (reportId !== this.reportId) throw new Error('unexpected report id');
    const bytes = new Uint8Array(data);
    this.sent.push(bytes);
    for (const reply of this.respond?.(bytes) ?? []) {
      setTimeout(() => {
        const event = new Event('inputreport');
        event.data = new DataView(Uint8Array.from(reply).buffer);
        event.reportId = 0;
        this.dispatchEvent(event);
      }, 0);
    }
  }
}
