export class AutoOpenController {
    constructor({ readSettings, openCanvas }) {
        this.readSettings = readSettings;
        this.openCanvas = openCanvas;
        this.opened = false;
        this.pendingRevision = undefined;
    }

    requestStarted(answerRevision) {
        this.pendingRevision = answerRevision;
    }

    markOpened() {
        this.opened = true;
    }

    async onAgentStop(answerRevision) {
        const requestRevision = this.pendingRevision;
        this.pendingRevision = undefined;
        if (requestRevision === undefined || this.opened || answerRevision <= requestRevision) return false;
        const settings = await this.readSettings();
        if (!settings.openAutomatically) return false;
        await this.openCanvas();
        this.opened = true;
        return true;
    }
}
