const firmware = [
  {
    name: 'PX4 1.18.0',
    target: 'px4_fmu-v6c_default',
    file: 'https://github.com/PX4/PX4-Autopilot/releases/download/v1.18.0/px4_fmu-v6c_default.px4',
    extension: '.px4',
    groundStation: 'QGroundControl',
    bridge: '--autopilot px4-sitl 127.0.0.1:4560',
    launch: 'make px4_sitl none_iris',
  },
  {
    name: 'ArduCopter 4.7.3',
    target: 'Pixhawk6C',
    file: 'https://firmware.ardupilot.org/Copter/stable-4.7.3/Pixhawk6C/arducopter.apj',
    extension: '.apj',
    groundStation: 'Mission Planner or QGroundControl',
    bridge: '--autopilot ardupilot-sitl 127.0.0.1:9002',
    launch: 'Tools/autotest/sim_vehicle.py -v ArduCopter -f X --model JSON:127.0.0.1 --out udp:127.0.0.1:14550',
  },
] as const

export function PixhawkFirmware() {
  return (
    <details>
      <summary className="cursor-pointer">Pixhawk 6C firmware and SITL</summary>
      <p className="mt-1">Use SITL while the board is unavailable. Board firmware downloads are for a physical Pixhawk 6C.</p>
      <ul className="mt-2 grid gap-2 md:grid-cols-2">
        {firmware.map(({ name, target, file, extension, groundStation, bridge, launch }) => (
          <li className="min-w-0 rounded-sm border border-line px-2 py-2" key={name}>
            <p className="font-semibold text-fg">{name} · {groundStation}</p>
            <a className="text-accent" href={file} target="_blank" rel="noreferrer">Download {target} ({extension})</a>
            <p className="mt-1">Blaze AppImage arguments</p>
            <code className="block break-words">{bridge}</code>
            <p className="mt-1">Autopilot SITL command</p>
            <code className="block break-words">{launch}</code>
          </li>
        ))}
      </ul>
      <p className="mt-1">
        External HITL needs simulation-capable board firmware.
        {' '}<a className="text-accent" href="https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/Boda/documentation/guide/linux-autopilot.md#pixhawk-6c-firmware" target="_blank" rel="noreferrer">
          Pixhawk 6C setup
        </a>
      </p>
    </details>
  )
}
