import Image from 'next/image'
import { Suspense } from 'react'
import { DownloadButtons, PersonalDownloadButtons } from '@/components/downloads'
import { CupIcon } from '@/components/icons'
import { getLatestRelease, RELEASES_URL, REPO_URL } from '@/lib/release'
import collaboration from '@/public/collaboration.png'
import screenshot from '@/public/screenshot.png'

const KOFI_URL = 'https://ko-fi.com/lefterisdev'

const FEATURES = [
  { title: 'Pattern workflow', body: <>Sketch beats in the channel rack, write melodies in the piano roll, arrange patterns and audio in the playlist.</> },
  { title: 'Plugin hosting', body: <>Load your VST3, VST2 and CLAP instruments and effects alongside the built-in ones.</> },
  { title: 'Record audio & MIDI', body: <>Track vocals and guitars or play parts in from a MIDI keyboard.</> },
  {
    title: 'Scriptable projects',
    body: <>Projects (<code>.arkane</code>) are plain JSON, so scripts and coding agents can write them. The app reloads on change.</>,
  },
]

const COLLAB = [
  { title: 'See each other work', body: <>Everyone has a name, a color and a live pointer. You see which pattern, channel or clip each person is on.</> },
  { title: 'Join with a code', body: <>Up to 12 people per project. The same code opens it again later, and you can add a password.</> },
  { title: 'Samples come along', body: <>Drop in a sample or record a take and the others get it automatically. Chat is built in.</> },
  { title: 'Nothing to merge', body: <>Every change is saved as you make it. Undo only takes back your own edits, and playback stays yours.</> },
]

const INSTRUMENTS: [string, string][] = [
  ['Piano', 'Grands, uprights, felt, electric pianos, lo-fi and ambient patches'],
  ['Mosaic', 'Layered workstation: piano, EPs, organ, FM, strings, brass, choir, synths'],
  ['Polygon', '90s digital ROMpler: glassy pads, slap bass, choirs, orchestra hits'],
  ['Hexa', '6-operator FM synth with all 32 algorithms, loads DX7 .syx cartridges'],
  ['Atmos', 'Wavetable, granular and air layers with shimmer reverb and freeze'],
  ['Guitar', 'Modelled acoustic, nylon and electric guitars with strums, slides and amp'],
  ['Bassline', '303 acid, 808/sub, reese, wobble, FM and modelled finger/slap/upright'],
  ['Chiptune', '8-bit NES / Game Boy channels, arpeggiator, retro drum kits and SFX'],
  ['Classic Drum Machines', 'Synthesized 808, 909, 606, CR-78, Linn, DMX, 707 and more'],
  ['Studio Drums', 'Sampled acoustic kits with a 21-genre groove library'],
  ['Concerto', 'Strings, harpsichord, organ, choir, woodwinds, brass, harp and timpani'],
  ['Sampler · Triple Osc', 'Play any audio file across the keys; a simple three-oscillator synth'],
]

const EFFECTS = [
  'Parametric EQ', 'Compressor', 'Multiband Compressor', 'Limiter', 'Gate', 'Transient', 'Reverb', 'Delay', 'Chorus',
  'Phaser', 'Flanger', 'Tremolo', 'Distortion', 'Saturation', 'Filter', 'Bitcrusher', 'Stereo', 'VocalTune', 'Kabee amp',
]

function TitleBar({ title }: { title: string }) {
  return (
    <div className="titlebar">
      <span className="caret">▾</span>
      {title}
      <span className="btns" aria-hidden="true">– ▢ ✕</span>
    </div>
  )
}

export default async function Page({ searchParams }: PageProps<'/'>) {
  const release = await getLatestRelease()

  return (
    <>
      <header className="toolbar bevel">
        <a className="brand" href="#">
          <Image src="/logo.svg" alt="" width={28} height={28} unoptimized />
          ArkaneDAW
        </a>
        <nav className="menu">
          <a href="#features">Features</a>
          <a href="#collaboration">Collaboration</a>
          <a href="#instruments">Instruments</a>
          <a href={RELEASES_URL}>Releases</a>
          <a href={REPO_URL}>GitHub</a>
        </nav>
        <span className="spacer" />
        <a className="kofi bevel" href={KOFI_URL} target="_blank" rel="noopener noreferrer" title="Support ArkaneDAW on Ko-fi">
          <CupIcon />
          <span>Support</span>
        </a>
        <a className="lcd inset" href={release.notesUrl} title="Latest release">
          <span className="led" />
          <b>{release.version ? `v${release.version}` : 'latest'}</b>
          <small>latest</small>
        </a>
      </header>

      <main>
        <div className="hero">
          <span className="tag">
            <span className="led" />
            Free &amp; open source · MIT
          </span>
          <h1>
            Your whole <em>studio</em>, free and open source.
          </h1>
          <p className="lede">
            ArkaneDAW is a pattern-based digital audio workstation with a channel rack, piano roll, playlist and mixer, its own
            family of instruments and effects, VST3 / VST2 / CLAP hosting, audio and MIDI recording, and live
            collaboration.
          </p>
          <Suspense fallback={<DownloadButtons release={release} os="other" />}>
            <PersonalDownloadButtons release={release} searchParams={searchParams} />
          </Suspense>
        </div>

        <div className="window">
          <div className="frame">
            <TitleBar title="ArkaneDAW — Soul Session" />
            <Image
              src={screenshot}
              alt="ArkaneDAW with the playlist, channel rack, piano roll and mixer open"
              sizes="(max-width: 1180px) 100vw, 1132px"
              placeholder="blur"
              preload
            />
          </div>
        </div>

        <section id="features">
          <h2>Features</h2>
          <p className="h2-sub">Everything you need to finish a track.</p>
          <div className="features">
            {FEATURES.map((f) => (
              <div className="feature" key={f.title}>
                <h3>
                  <span className="led" />
                  {f.title}
                </h3>
                <p>{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="collaboration">
          <h2>Live Collaboration</h2>
          <p className="h2-sub">Make a track together, in the same project, at the same time.</p>
          <div className="frame collab">
            <TitleBar title="ArkaneDAW — Midnight Session" />
            <Image
              src={collaboration}
              alt="Four people in one ArkaneDAW project: named pointers and colored marks on the clips, patterns and channels they are working on, with the session chat open"
              sizes="(max-width: 720px) 250vw, (max-width: 1120px) 100vw, 1072px"
              placeholder="blur"
            />
          </div>
          <div className="features">
            {COLLAB.map((f) => (
              <div className="feature" key={f.title}>
                <h3>
                  <span className="led" />
                  {f.title}
                </h3>
                <p>{f.body}</p>
              </div>
            ))}
          </div>
          <p className="fine">
            Free, no account needed. Shared projects and their samples are uploaded to ArkaneDAW&apos;s cloud and deleted once nobody
            has opened them for 30 days. VST and CLAP plugins have to be installed on each computer.
          </p>
        </section>

        <section id="instruments">
          <h2>Built in</h2>
          <p className="h2-sub">13 instruments and 19 effects, ready on first launch.</p>
          <div className="rack">
            <TitleBar title="Channel rack" />
            <ul className="rows">
              {INSTRUMENTS.map(([name, desc]) => (
                <li className="row" key={name}>
                  <span className="led" />
                  <span className="name">{name}</span>
                  <span className="desc">{desc}</span>
                </li>
              ))}
            </ul>
          </div>
          <ul className="fx">
            {EFFECTS.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </section>
      </main>

      <footer>
        <span>ArkaneDAW · MIT License</span>
        <a href={REPO_URL}>Source on GitHub</a>
        <a href={RELEASES_URL}>All releases</a>
        {release.checksumsUrl && <a href={release.checksumsUrl}>SHA256SUMS</a>}
      </footer>
    </>
  )
}
