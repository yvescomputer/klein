import { useState } from "react";
import { Check, Zap } from "./icons/index.js";
import type { MachineBudget } from "@klein-kit/server";
import { Button, Checkbox, Disclosure, LabeledField, Row, SelectField, TextArea, TextField, Toggle } from "./controls.js";
import type { MachineSettings, MachineSnapshot, MachineView, ProjectRouting } from "../shared/machines.js";
import type { Project } from "../shared/ipc.js";
import { Facts } from "./facts.js";
import { machineBrief, machineLabel, splitList, targetOptions } from "./machine-status.js";

type Save = (patch: Partial<MachineSettings>) => void;
interface TargetOptions {
  data: MachineSnapshot;
  value: string;
  project?: string | undefined;
  source?: string | undefined;
  inherit?: string;
}

function Targets({ data, value, project, source, inherit }: TargetOptions) {
  const items = targetOptions(data, project, source);
  return (
    <>
      {inherit && <option value="">{inherit}</option>}
      {value && !items.some((item) => item.id === value) && <option value={value} disabled>Unavailable machine</option>}
      {items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
    </>
  );
}

export function Target({ label, onChange, ...options }: TargetOptions & {
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <LabeledField label={label}>
      <SelectField value={options.value} onChange={(event) => onChange(event.target.value)}>
        <Targets {...options} />
      </SelectField>
    </LabeledField>
  );
}

export function Sharing({ data, project, chatId, save, pair }: {
  data: MachineSnapshot;
  project: Project;
  chatId?: string | undefined;
  save: Save;
  pair: () => void;
}) {
  const { settings } = data;
  const config: ProjectRouting = settings.projects[project.id] ?? { shareWith: [], extras: [] };
  const [extras, setExtras] = useState(config.extras.join("\n"));
  const [setup, setSetup] = useState(config.setup ?? "");
  const update = (next: ProjectRouting) => save({ projects: { ...settings.projects, [project.id]: next } });
  const peers = data.machines.filter((m) => m.connection.kind === "remote" && m.connection.id !== project.connectionId);
  return (
    <>
      <p>Trusted computers can receive this project’s files, uncommitted changes, prompts and chat context. They run code as their signed-in user.</p>
      {peers.map((peer) => {
        const id = peer.connection.id;
        const checked = config.shareWith.includes(id);
        return (
          <label key={id} className="mc-card mc-row">
            <Checkbox
              checked={checked}
              onChange={() => {
                const next = { ...config, shareWith: checked ? config.shareWith.filter((key) => key !== id) : [...config.shareWith, id] };
                if (checked && next.target === id) delete next.target;
                update(next);
              }}
            />
            <span className="mc-grow">
              <strong>{machineLabel(peer)}</strong>
              <small>{peer.health && !peer.health.compute ? "Enable background compute on this computer" : <Facts text={machineBrief(peer)} />}</small>
            </span>
            <small>{peer.connection.url}</small>
          </label>
        );
      })}
      {!peers.length && <Button variant="primary" onClick={pair}>Connect a computer…</Button>}
      <div className="field-grid">
        <Target
          label="Threads and commands in this project"
          data={data}
          project={project.id}
          source={project.connectionId}
          value={config.target ?? ""}
          inherit="Use default"
          onChange={(value) => {
            const next = { ...config };
            if (value) next.target = value;
            else delete next.target;
            update(next);
          }}
        />
        {chatId && (
          <Target
            label="Tasks from this chat"
            data={data}
            project={project.id}
            source={project.connectionId}
            value={settings.chats[chatId] ?? ""}
            inherit="Use project setting"
            onChange={(value) => {
              const chats = { ...settings.chats };
              if (value) chats[chatId] = value;
              else delete chats[chatId];
              save({ chats });
            }}
          />
        )}
      </div>
      <p>Pick a computer to run what agents start there. Chats you start run on the computer shown in the composer.</p>
      <Disclosure title="Prepare isolated copies" hint={config.extras.length || config.setup ? "Custom" : "Default"}>
        <p>Ignored files and common credential filenames are excluded. Only add files you trust every selected computer to read. Extra files stay out of the patch.</p>
        <LabeledField label="Extra files from this computer, one relative path per line">
          <TextArea mono rows={2} spellCheck={false} value={extras} placeholder="config/dev.local.json" onChange={(e) => setExtras(e.target.value)} />
        </LabeledField>
        <LabeledField label="Run after creating each remote copy">
          <TextField spellCheck={false} value={setup} placeholder="Optional setup command" onChange={(e) => setSetup(e.target.value)} />
        </LabeledField>
        <Button
          variant="primary"
          disabled={extras === config.extras.join("\n") && setup === (config.setup ?? "")}
          onClick={() => update({ ...config, extras: extras.split("\n").map((v) => v.trim()).filter(Boolean), setup })}
        >
          Save preparation
        </Button>
      </Disclosure>
    </>
  );
}

export function Wake({ machine, data, save, wake }: { machine: MachineView; data: MachineSnapshot; save: Save; wake: () => void }) {
  const id = machine.connection.id;
  const stored = data.settings.wake[id];
  const [mac, setMac] = useState(stored?.mac ?? "");
  const [automatic, setAutomatic] = useState(stored?.automatic ?? false);
  return <>
    <h3>Wake {machineLabel(machine)}</h3>
    <p>Send a Wake-on-LAN packet from this computer. The sleeping computer needs compatible hardware on the same local network.</p>
    <LabeledField label="Ethernet MAC address">
      <TextField value={mac} placeholder="00:11:22:33:44:55" spellCheck={false} onChange={(event) => setMac(event.target.value)} />
    </LabeledField>
    <Row title="Wake when needed for a task">
      {(label) => <Toggle {...label} checked={automatic} onChange={setAutomatic} />}
    </Row>
    <div className="mc-row">
      <Button variant="primary" onClick={() => {
        const next = { ...data.settings.wake };
        if (mac.trim()) next[id] = { mac: mac.trim(), automatic }; else delete next[id];
        save({ wake: next });
      }}>Save Wake-on-LAN</Button>
      {stored && <Button disabled={machine.connection.status === "connected"} onClick={wake}><Zap size={14}/>Wake now</Button>}
    </div>
  </>;
}

export function Hosting({ data, save, onConnections }: {
  data: MachineSnapshot; save: Save; onConnections: () => void;
}) {
  const { settings } = data;
  const [budget, setBudget] = useState(settings.budget);
  const [tags, setTags] = useState(settings.specialties.join(", "));
  const [apps, setApps] = useState(settings.budget.pauseApps?.join(", ") ?? "");
  function number(key: keyof Pick<MachineBudget, "maxTasks" | "maxCpuPercent" | "reserveMemoryGB" | "minBatteryPercent">, label: string, max: number, min = 0) {
    return <LabeledField label={label}>
      <TextField
        type="number"
        min={min}
        max={max}
        placeholder="Default"
        value={budget[key] ?? ""}
        onChange={({ target }) => {
          const next = { ...budget };
          if (target.value) next[key] = Number(target.value); else delete next[key];
          setBudget(next);
        }} />
    </LabeledField>;
  }
  const hours = budget.hours;
  const limits = { ...budget, pauseApps: splitList(apps) };
  return (
    <>
      <section className="settings-section">
        <Row
          title="Allow background compute"
          hint={
            <>
              Paired devices can open terminals, run jobs and sync projects. Requires{" "}
              <Button size="sm" variant="link" onClick={onConnections}>Remote Access</Button>
              {" "}and full-auto permission here. Only pair trusted devices.
            </>
          }
        >
          {(label) => <Toggle {...label} checked={settings.hostCompute} onChange={(hostCompute) => save({ hostCompute })} />}
        </Row>
        <h3 className="settings-subhead">Agent tasks</h3>
        <div className="settings-group">
          <Row title="Default computer" hint="Agents’ threads and commands stay on the computer they start on unless you pick one.">
            {(label) => (
              <SelectField {...label} value={settings.target ?? ""} onChange={(event) => save({ target: event.target.value })}>
                <Targets data={data} value={settings.target ?? ""} inherit="Where it starts" />
              </SelectField>
            )}
          </Row>
          <Row title="Overload alerts" hint="Notify me when a computer stays under heavy load.">
            {(label) => <Toggle {...label} checked={settings.notifyPressure} onChange={(notifyPressure) => save({ notifyPressure })} />}
          </Row>
          <Row title="Pause new background work" hint="Tasks already running here can finish.">
            {(label) => (
              <Toggle
                {...label}
                checked={!!settings.budget.paused}
                onChange={(paused) => {
                  setBudget({ ...budget, paused });
                  save({ budget: { ...settings.budget, paused } });
                }}
              />
            )}
          </Row>
        </div>
        <Disclosure title="Limits and schedule">
          <p>Klein checks these limits before it starts background tasks on this computer.</p>
          <form onSubmit={(event) => {
            event.preventDefault();
            save({ specialties: splitList(tags), budget: limits });
          }}>
            <div className="field-grid">
              {number("maxTasks", "Concurrent tasks", 100, 1)}
              {number("reserveMemoryGB", "Keep free (GB)", 65536)}
              {number("maxCpuPercent", "Pause above CPU %", 100, 1)}
              {number("minBatteryPercent", "Pause below battery %", 100)}
              <LabeledField label="Specialties">
                <TextField placeholder="iOS, rendering, CI" value={tags} onChange={(e) => setTags(e.target.value)} />
              </LabeledField>
            </div>
            <LabeledField label="Pause while these apps run">
              <TextField placeholder="Process names, separated by commas" value={apps} onChange={(e) => setApps(e.target.value)} />
            </LabeledField>
            <label className="mc-check">
              <Checkbox checked={!!budget.onlyIdle} onChange={(e) => setBudget({ ...budget, onlyIdle: e.target.checked })} />
              Only run when idle
            </label>
            <label className="mc-check">
              <Checkbox checked={!!hours} onChange={(e) => {
                const next = { ...budget };
                if (e.target.checked) next.hours = [19, 8];
                else delete next.hours;
                setBudget(next);
              }} />
              Restrict to certain hours
            </label>
            {hours && (
              <div className="field-grid">
                {["From", "Until"].map((label, i) => (
                  <LabeledField key={label} label={label}>
                    <SelectField value={hours[i]} onChange={(e) => setBudget({
                      ...budget,
                      hours: i ? [hours[0], Number(e.target.value)] : [Number(e.target.value), hours[1]],
                    })}>
                      {Array.from({ length: 24 }, (_, j) => <option key={j} value={j}>{String(j).padStart(2, "0")}:00</option>)}
                    </SelectField>
                  </LabeledField>
                ))}
              </div>
            )}
            <Button variant="primary" type="submit"><Check size={14} />Save limits and preferences</Button>
          </form>
        </Disclosure>
      </section>
    </>
  );
}
