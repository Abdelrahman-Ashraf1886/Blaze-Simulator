import { Readout, Readouts } from './section'

export function ThrustFactorReadout({ value, testId }: { value: string; testId?: string }) {
  const [factor = '', fit = '', pack] = value.split(' · ')
  return (
    <div data-testid={testId}>
      <Readouts>
        <Readout stacked label="Thrust curve factor (THR_MDL_FAC)" value={factor.replace(/^THR_MDL_FAC /, '')} />
        {pack && (
          <>
            <Readout stacked label="Fit error" value={fit.replace(/^Fit error /, '')} />
            <Readout stacked label="Pack state" value={pack} />
          </>
        )}
      </Readouts>
      {!pack && <p className="text-label text-fg-muted">{fit}</p>}
    </div>
  )
}
