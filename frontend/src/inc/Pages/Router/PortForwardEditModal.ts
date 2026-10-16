import {FfrEitherOr, FfrField, FfrInput, FfrIpInput, FfrModal, FfrSection, FfrSegmented, FfrSelect, FfrSwitch} from '../../Components/FfrModal.js';

/**
 * A reverse-proxy stream listen offered as a port-forward target (its id, label + port).
 */
export type StreamListenOption = {id: number; name: string; port: number;};

/**
 * Parse a WAN port field value ("443" or "8000-8010") into a start/end pair.
 * @param value - the raw field value
 * @returns {{start: number; end: number;}} start (0 if empty/invalid) and end (0 = single)
 */
function parsePortRange(value: string): {start: number; end: number;} {
    const match = (/^(\d+)(?:\s*-\s*(\d+))?$/u).exec(value.trim());

    if (match === null) {
        return {start: 0, end: 0};
    }

    return {
        start: parseInt(match[1], 10) || 0,
        end: match[2] ? (parseInt(match[2], 10) || 0) : 0
    };
}

/**
 * PortForwardEditModal — create/edit one inbound firewall / port-forwarding rule
 * (Pi-router epic, Phase 2), in the FlyingFish `.ffr` design language (see {@link FfrModal}):
 * a sectioned form with segmented controls and a switch, matching the Router page. The WAN
 * port field accepts a single port or a range (`8000-8010`, forwarded 1:1). The
 * destination-type toggle hides the host fields (+ family) for a `router` rule.
 */
export class PortForwardEditModal {

    protected readonly _modal: FfrModal;

    protected _id: number = 0;

    protected readonly _segTarget: FfrSegmented;

    protected readonly _segProto: FfrSegmented;

    protected readonly _segFamily: FfrSegmented;

    protected readonly _inWanPort: FfrInput;

    /**
     * The WAN interface multi-select chips + their state. An empty selection = all
     * interfaces / the global WAN (stored as an empty `wan_interface`).
     */
    protected readonly _interfaceChips: JQuery;

    protected _interfaceOptions: string[] = [];

    protected readonly _interfaceSelected: Set<string> = new Set();

    protected readonly _inHostIp: FfrIpInput;

    protected readonly _inHostPort: FfrInput;

    /**
     * Either/or for a `host` target: a manually-typed host IP+port, or a reverse-proxy
     * stream listen chosen from the select (resolved to the nginx IP + listen port server-side).
     */
    protected readonly _eoHost: FfrEitherOr;

    protected readonly _selListen: FfrSelect;

    protected _listenOptions: StreamListenOption[] = [];

    protected readonly _inDescription: FfrInput;

    protected readonly _switchEnabled: FfrSwitch;

    /**
     * Field wrappers toggled by the destination type (hidden for a `router` target, and the
     * family also hidden when a stream listen is the target).
     */
    protected readonly _fieldFamily: FfrField;

    /**
     * constructor
     */
    public constructor() {
        this._modal = new FfrModal('Add inbound rule', 'Save changes');
        const body = this._modal.getBody();

        // --- Incoming (WAN) -----------------------------------------------------------------------------------------
        const secIn = new FfrSection(body, 'Incoming (WAN)');
        const rowIn = FfrField.row(secIn.element);

        this._segProto = new FfrSegmented([
            {key: 'tcp', label: 'TCP'},
            {key: 'udp', label: 'UDP'},
            {key: 'both', label: 'Both'}
        ], 'tcp');
        new FfrField(rowIn, 'Protocol').mount(this._segProto.element);

        this._inWanPort = new FfrInput(true, '443');
        new FfrField(rowIn, 'WAN port', 'A range is ok: <code>8000-8010</code> (forwarded 1:1).').mount(this._inWanPort.element);

        // WAN interface(s): scope the rule to one or more incoming NICs. None selected = all
        // interfaces / the global WAN. Essential in attach mode (no WAN role) to name the NIC.
        this._interfaceChips = jQuery('<div class="ffr-ifchips"></div>');
        new FfrField(
            secIn.element,
            'WAN interface(s)',
            'Which incoming NIC(s) this rule listens on. None selected = all interfaces.'
        ).mount(this._interfaceChips);
        this._renderInterfaceChips();

        this._segFamily = new FfrSegmented([
            {key: 'ipv4', label: 'IPv4'},
            {key: 'ipv6', label: 'IPv6'}
        ], 'ipv4');
        this._fieldFamily = new FfrField(secIn.element, 'Address family', 'Must match the target host.');
        this._fieldFamily.mount(this._segFamily.element);

        // --- Destination --------------------------------------------------------------------------------------------
        const secDst = new FfrSection(body, 'Destination');

        this._segTarget = new FfrSegmented([
            {key: 'host', label: 'A LAN host'},
            {key: 'router', label: 'This router'}
        ], 'host');
        new FfrField(
            secDst.element,
            'Send to',
            'Forward to a device behind the router (DNAT), or open the port on the Pi itself.'
        ).mount(this._segTarget.element);
        this._segTarget.onChange(() => this._syncTargetFields());

        // Host target = either a manually-typed LAN host, or a reverse-proxy stream listen.
        this._eoHost = new FfrEitherOr([
            {key: 'manual', label: 'Manual host'},
            {key: 'listen', label: 'Reverse proxy stream'}
        ], 'manual');
        secDst.element.append(this._eoHost.element);
        this._eoHost.onChange(() => this._syncTargetFields());

        const rowHost = FfrField.row(this._eoHost.panel('manual'));
        this._inHostIp = new FfrIpInput('192.168.50.170');
        new FfrField(rowHost, 'Host IP', 'A LAN IPv4 or IPv6 address.').mount(this._inHostIp.element);
        this._inHostPort = new FfrInput(true, '');
        new FfrField(rowHost, 'Host port', 'Blank / 0 = same as the WAN port.').mount(this._inHostPort.element);

        this._selListen = new FfrSelect();
        new FfrField(
            this._eoHost.panel('listen'),
            'Stream listen',
            'An external reverse-proxy stream; DNATs to the nginx container — no host port needed.'
        ).mount(this._selListen.element);
        this._renderListenOptions();

        // --- Options ------------------------------------------------------------------------------------------------
        const secOpt = new FfrSection(body, 'Options');
        this._inDescription = new FfrInput(false, 'e.g. NAS / web');
        new FfrField(secOpt.element, 'Description').mount(this._inDescription.element);
        this._switchEnabled = new FfrSwitch('Enable rule now', true);
        secOpt.element.append(this._switchEnabled.element);

        this._syncTargetFields();
    }

    /**
     * Show/hide the host-only fields (family + host IP/port) by destination type.
     * @protected
     */
    protected _syncTargetFields(): void {
        const isHost = this._segTarget.getValue() === 'host';
        const isListen = isHost && this._eoHost.getActiveKey() === 'listen';
        this._eoHost.element.css('display', isHost ? '' : 'none');
        // The family is derived from the target: a router pinhole is dual-stack, and a stream
        // listen resolves to the nginx IP server-side — so the family picker only applies to a
        // manually-typed host.
        this._fieldFamily.element.css('display', isHost && !isListen ? '' : 'none');
    }

    // --- open/close + save --------------------------------------------------------------------------------------------

    /**
     * setTitle
     * @param text - dialog title
     */
    public setTitle(text: string): void {
        this._modal.setTitle(text);
    }

    /**
     * setOnSave
     * @param fn - save handler
     */
    public setOnSave(fn: () => void): void {
        this._modal.setOnSave(fn);
    }

    /**
     * show
     */
    public show(): void {
        this._modal.show();
    }

    /**
     * hide
     */
    public hide(): void {
        this._modal.hide();
    }

    // --- values -------------------------------------------------------------------------------------------------------

    /**
     * setId
     * @param id - the rule id (0 = create)
     */
    public setId(id: number): void {
        this._id = id;
    }

    /**
     * getId
     */
    public getId(): number {
        return this._id;
    }

    /**
     * setEnabled
     * @param enabled - on-state
     */
    public setEnabled(enabled: boolean): void {
        this._switchEnabled.setOn(enabled);
    }

    /**
     * getEnabled
     */
    public getEnabled(): boolean {
        return this._switchEnabled.isOn();
    }

    /**
     * setDescription
     * @param value - description
     */
    public setDescription(value: string): void {
        this._inDescription.setValue(value);
    }

    /**
     * getDescription
     */
    public getDescription(): string {
        return this._inDescription.getValue();
    }

    /**
     * setTargetType
     * @param value - `host` | `router`
     */
    public setTargetType(value: string): void {
        this._segTarget.setValue(value === 'router' ? 'router' : 'host');
        this._syncTargetFields();
    }

    /**
     * getTargetType
     */
    public getTargetType(): string {
        return this._segTarget.getValue();
    }

    /**
     * setProto
     * @param value - `tcp` | `udp` | `both`
     */
    public setProto(value: string): void {
        this._segProto.setValue(value);
    }

    /**
     * getProto
     */
    public getProto(): string {
        return this._segProto.getValue();
    }

    /**
     * setFamily
     * @param value - `ipv4` | `ipv6`
     */
    public setFamily(value: string): void {
        this._segFamily.setValue(value === 'ipv6' ? 'ipv6' : 'ipv4');
    }

    /**
     * getFamily
     */
    public getFamily(): string {
        return this._segFamily.getValue();
    }

    /**
     * setWanPort — the range start (recomposes the field, keeping any range end).
     * @param value - port
     */
    public setWanPort(value: number): void {
        const {end} = parsePortRange(this._inWanPort.getValue());
        this._inWanPort.setValue(value > 0 ? (end > value ? `${value}-${end}` : `${value}`) : '');
    }

    /**
     * getWanPort — the range start.
     */
    public getWanPort(): number {
        return parsePortRange(this._inWanPort.getValue()).start;
    }

    /**
     * setWanPortEnd — the range end (recomposes the field, keeping the start).
     * @param value - end port (0 = single)
     */
    public setWanPortEnd(value: number): void {
        const {start} = parsePortRange(this._inWanPort.getValue());
        this._inWanPort.setValue(start > 0 ? (value > start ? `${start}-${value}` : `${start}`) : '');
    }

    /**
     * getWanPortEnd — the range end (0 = single port).
     */
    public getWanPortEnd(): number {
        return parsePortRange(this._inWanPort.getValue()).end;
    }

    /**
     * setTargetHost
     * @param value - host IP
     */
    public setTargetHost(value: string): void {
        this._inHostIp.setValue(value);
    }

    /**
     * getTargetHost — the manually-typed host IP (empty when the target is a stream listen).
     */
    public getTargetHost(): string {
        return this.getTargetMode() === 'listen' ? '' : this._inHostIp.getValue();
    }

    /**
     * Whether the manually-typed host IP is a well-formed address (manual-host mode only).
     */
    public isTargetHostValid(): boolean {
        return this._inHostIp.isValid();
    }

    /**
     * setTargetPort
     * @param value - host port (0 = same as WAN)
     */
    public setTargetPort(value: number): void {
        this._inHostPort.setValue(value > 0 ? `${value}` : '');
    }

    /**
     * getTargetPort — the host port (0 when the target is a stream listen).
     */
    public getTargetPort(): number {
        return this.getTargetMode() === 'listen' ? 0 : (parseInt(this._inHostPort.getValue(), 10) || 0);
    }

    /**
     * The active host-target mode: `manual` (typed IP+port) or `listen` (reverse-proxy stream).
     */
    public getTargetMode(): 'manual' | 'listen' {
        return this._eoHost.getActiveKey() === 'listen' ? 'listen' : 'manual';
    }

    /**
     * setListenOptions — the reverse-proxy stream listens offered as targets.
     * @param options - the stream listens ({id, name, port})
     */
    public setListenOptions(options: StreamListenOption[]): void {
        this._listenOptions = options;
        this._renderListenOptions();
    }

    /**
     * getTargetListenId — the selected stream listen id, or 0 when the target is a manual host.
     */
    public getTargetListenId(): number {
        if (this.getTargetMode() !== 'listen') {
            return 0;
        }

        return parseInt(this._selListen.getSelectedValue(), 10) || 0;
    }

    /**
     * setTargetListenId — select a stream listen (0 = manual host); switches the either/or.
     * @param id - the listen id
     */
    public setTargetListenId(id: number): void {
        if (id > 0) {
            this._selListen.setSelectedValue(`${id}`);
            this._eoHost.setActiveKey('listen');
        } else {
            this._eoHost.setActiveKey('manual');
        }

        this._syncTargetFields();
    }

    /**
     * Populate the stream-listen select from the current options ("name · :port").
     * @protected
     */
    protected _renderListenOptions(): void {
        if (this._listenOptions.length === 0) {
            this._selListen.setValues([{key: '0', value: 'No external stream listens defined'}]);

            return;
        }

        this._selListen.setValues(
            this._listenOptions.map((option) => ({
                key: `${option.id}`,
                value: `${option.name} · :${option.port}`
            }))
        );
    }

    /**
     * setInterfaceOptions — the live host NICs to offer as ingress-interface choices.
     * @param names - the interface names
     */
    public setInterfaceOptions(names: string[]): void {
        this._interfaceOptions = names;
        this._renderInterfaceChips();
    }

    /**
     * setWanInterfaces — select the given interfaces from a comma-separated list ('' = all).
     * @param csv - the stored `wan_interface` value
     */
    public setWanInterfaces(csv: string): void {
        this._interfaceSelected.clear();

        for (const name of csv.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '')) {
            this._interfaceSelected.add(name);
        }

        this._renderInterfaceChips();
    }

    /**
     * getWanInterfaces — the selected interfaces as a comma-separated list ('' = all).
     */
    public getWanInterfaces(): string {
        return Array.from(this._interfaceSelected).join(',');
    }

    /**
     * Render the "All interfaces" chip + one toggle chip per interface, reflecting the
     * current selection. A selected NIC no longer in the live list is still shown (so a
     * stale rule stays editable).
     * @protected
     */
    protected _renderInterfaceChips(): void {
        this._interfaceChips.empty();

        const allChip = jQuery(
            `<button type="button" class="ffr-ifchip${this._interfaceSelected.size === 0 ? ' active' : ''}">All interfaces</button>`
        );
        allChip.on('click', () => {
            this._interfaceSelected.clear();
            this._renderInterfaceChips();
        });
        allChip.appendTo(this._interfaceChips);

        const names = [...this._interfaceOptions];

        for (const selected of this._interfaceSelected) {
            if (!names.includes(selected)) {
                names.push(selected);
            }
        }

        for (const name of names) {
            const on = this._interfaceSelected.has(name);
            const chip = jQuery(`<button type="button" class="ffr-ifchip${on ? ' active' : ''}"></button>`).text(name);
            chip.on('click', () => {
                if (this._interfaceSelected.has(name)) {
                    this._interfaceSelected.delete(name);
                } else {
                    this._interfaceSelected.add(name);
                }

                this._renderInterfaceChips();
            });
            chip.appendTo(this._interfaceChips);
        }
    }

    /**
     * resetValues
     */
    public resetValues(): void {
        this.setId(0);
        this.setEnabled(true);
        this.setDescription('');
        this.setProto('tcp');
        this.setFamily('ipv4');
        this._inWanPort.setValue('');
        this.setTargetHost('');
        this._inHostPort.setValue('');
        this.setTargetType('host');
        this.setTargetListenId(0);
        this._interfaceSelected.clear();
        this._renderInterfaceChips();
    }

}
