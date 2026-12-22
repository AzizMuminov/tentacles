/**
 * What an agent of the plan is given at its start and a judge at each review, gathered from the plan folder, the parts
 * folder and what the program keeps.
 * @module
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Colony, Run } from './colony.ts'
import { firstLine, usedBy } from './parts.ts'
import { PICTURE_FILE, readAccepted, readPictures } from './pictures.ts'
import type { PictureFolder } from './pictures.ts'
import { goalKey, MATERIAL_FILE, notesFor, teamFolder } from './plan.ts'
import { findingsText } from './posts.ts'
import { dayAndTime, wordsAbout } from './requests.ts'
import { aboveOf, finishedText, isShare, recordFile, topOf, withAbove } from './seats.ts'
import type { Seat } from './seats.ts'
import type { Showing } from './showing.ts'
import { bound, handOnAsItIsText, lookFirstText, requestFromText } from './texts.ts'
import type { Brief, PicturesGiven, PieceOf, Review, UsedPiece, WholeForBrief } from './texts.ts'
import { USER_FILE, userNotes } from './user-notes.ts'
import { CURRENT } from './versions.ts'

/** What a judge and an agent of the same team are both given. */
export interface Shared {
  readonly asked: string
  readonly askedPictures: readonly string[]
  readonly words: string | undefined
  readonly user: string | undefined
  readonly project: string
  readonly material: string | undefined
}

/** Gathers what agents and judges are given. */
export interface Briefs {
  /**
   * Everything an agent's first message is built from, as it stands now.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   * @returns what `briefText` takes.
   */
  brief(current: Run, seat: Seat): Promise<Brief>
  /**
   * What a team's agents and the judges of their work are both given, as it stands now.
   * @param current - the plan being worked on.
   * @param seat - the place of the agent, or of the one whose work is judged.
   * @returns the texts.
   */
  shared(current: Run, seat: Seat): Promise<Shared>
  /**
   * What a place's task is one piece of.
   * @param seat - the place.
   * @returns the goal and its other pieces; undefined for a place whose task is a whole one.
   */
  pieceOf(seat: Seat): PieceOf | undefined
  /** @returns the run's picture folder with the picture files in it, by name; undefined when the run names no folder. */
  pictures(): Promise<PicturesGiven | undefined>
  /**
   * The pictures earlier judges kept of a place's part: of its team's newest accepted result, and of its own last open
   * review.
   * @param current - the plan being worked on.
   * @param seat - the place.
   * @returns the folders; undefined when this run keeps no pictures.
   */
  picturesBefore(current: Run, seat: Seat): Promise<Review['before']>
}

/** The content of a file that need not exist. */
async function readIfThere(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    // The file does not exist until something has been written into it.
    return undefined
  }
}

/**
 * Create the gatherer.
 * @param colony - the shared state.
 * @param showing - lists the teams and the requests for whoever looks for the thing a request is about.
 * @returns the functions that gather.
 */
export function createBriefs(colony: Colony, showing: Showing): Briefs {
  const { settings, records } = colony
  const { partsDir, planDir, limits, tools } = settings

  /** What a team has written into its material file so far, cut to the limit; undefined while it wrote nothing. */
  const materialOf = async (dir: string, team: string): Promise<string | undefined> => {
    const text = (await readIfThere(join(dir, teamFolder(team), MATERIAL_FILE)))?.trim() ?? ''
    return text.length === 0 ? undefined : bound(text, limits.materialChars)
  }

  /** What the user said after seeing the result that concerns a team; undefined when nothing does. */
  const userSaid = async (dir: string, team: string): Promise<string | undefined> => {
    // An entry on its way to the file is read too.
    await records.settled()
    const text = await readIfThere(join(dir, 'results', USER_FILE))
    return text === undefined ? undefined : userNotes(text, team, limits.userChars)
  }

  const shared = async (current: Run, seat: Seat): Promise<Shared> => {
    const { team, line } = seat
    return {
      asked: current.task,
      askedPictures: current.taskPictures,
      words: team === undefined ? undefined : wordsAbout(current.requests, team, line, withAbove(seat).map(one => one.name)),
      user: team === undefined ? undefined : await userSaid(current.dir, team),
      project: current.plan.project,
      material: team === undefined ? undefined : await materialOf(current.dir, team),
    }
  }

  /** What a place's agent is told about the whole and the parts its team uses; undefined when the plan declares no whole. */
  const wholeFor = (current: Run, seat: Seat): WholeForBrief | undefined => {
    const { plan, whole: { entries } } = current
    const { whole } = plan
    const { team } = seat
    if (whole === undefined || team === undefined) return undefined
    const newest = current.whole.newest()
    const own = entries.get(team)
    const { folder } = topOf(seat)
    const holds = folder === undefined ? undefined : current.folders.get(folder)
    // A piece names what it uses itself.
    const used = seat.giver === undefined ? usedBy(plan, team) : []
    return {
      dir: newest === undefined ? undefined : `${partsDir}/${newest}`,
      text: whole.text,
      open: whole.open,
      join: team === whole.owner ? whole.join : undefined,
      part: folder,
      piece: seat.giver !== undefined,
      copyOf: folder === undefined || seat.giver !== undefined ? undefined : current.copies.get(folder),
      newest: own === undefined || folder === undefined
        ? undefined
        : { version: own.version, dir: `${partsDir}/${team}/${own.version}`, inFolder: seat.giver !== undefined || (holds?.team === team && holds.version === own.version) },
      uses: plan.teams.filter(({ id }) => used.includes(id)).map(({ id, goals }) => {
        const entry = entries.get(id)
        const at = goals.find(goal => !current.reached.has(goalKey(id, goal.number)))
        return {
          team: id,
          dir: `${partsDir}/${id}/${CURRENT}`,
          accepted: entry === undefined ? undefined : { version: entry.version, at: entry.accepted, account: entry.account },
          worksOn: at === undefined ? undefined : firstLine(at.text),
        }
      }),
    }
  }

  /** What a place uses of other pieces and teams, each with where it stands. */
  const usedPieces = (current: Run, seat: Seat): UsedPiece[] => seat.uses.map((name) => {
    const piece = seat.giver?.given.pieces.get(name)
    if (piece !== undefined) {
      const { name, state, result } = piece
      return { name, ready: state === 'accepted' && result !== undefined ? bound(result, limits.findingChars) : undefined }
    }
    // Without a whole no part gets a version, and nobody is told of one.
    if (current.plan.whole === undefined) return { name, ready: 'It is a team that works in the project\'s files: what is there now is the newest.' }
    const entry = current.whole.entries.get(name)
    return { name, ready: entry === undefined ? undefined : `Version ${entry.version} in \`${partsDir}/${name}/${CURRENT}/\`. ${entry.account}` }
  })

  /** What agents found out about a team's thing. */
  const knownOf = ({ posts }: Run, team: string): string | undefined => {
    const found = posts.findings(team, settings.shown.posts)
    return found.length === 0 ? undefined : findingsText(posts, found)
  }

  const keptPictures = async (dir: string, folder: string | undefined): Promise<PictureFolder | undefined> => {
    if (folder === undefined) return undefined
    const pictures = await readPictures(join(dir, 'results', folder))
    return pictures.length === 0 ? undefined : { dir: `${planDir}/results/${folder}`, pictures }
  }

  const pictures = async (): Promise<PicturesGiven | undefined> => {
    const dir = settings.pictures
    return dir === undefined ? undefined : { dir, files: (await readdir(dir)).filter(file => PICTURE_FILE.test(file)).sort() }
  }

  return {
    shared,
    pieceOf(seat) {
      const { giver } = seat
      if (giver === undefined || giver.given.only === seat) return undefined
      return {
        task: giver.task,
        finished: finishedText(giver),
        others: [...giver.given.pieces]
          .filter(([, piece]) => piece !== seat && piece.state !== 'replaced' && piece.state !== 'returned')
          .map(([name, piece]) => ({ name, task: firstLine(piece.task) })),
      }
    },
    async brief(current, seat) {
      const { plan } = current
      const { team, giver, before } = seat
      const own = giver === undefined ? plan.teams.find(one => one.id === team) : undefined
      const request = giver === undefined ? current.requests.find(one => one.request.number === seat.request)?.request : undefined
      const looking = request !== undefined && team === undefined
      const taken = seat.asIs ? handOnAsItIsText(tools.handover) : undefined
      const both = await shared(current, seat)
      const kind = seat.planGoal === undefined ? 'task' : 'goal'
      return {
        ...both,
        given: await pictures(),
        team: own?.text,
        notes: notesFor(plan, seat.role, team),
        materialFile: seat.planGoal === undefined
          ? undefined
          : { path: `${planDir}/${teamFolder(seat.planGoal.team)}/${MATERIAL_FILE}`, maxChars: limits.materialChars },
        earlier: before.names.length === 0 ? undefined : { kind, ...before, resultsDir: `${planDir}/results` },
        above: aboveOf(seat).map(above => ({
          name: above.name,
          task: firstLine(above.task),
          finished: above === giver ? finishedText(above) : undefined,
          record: `${planDir}/results/${recordFile(above)}`,
        })),
        things: looking ? showing.teams(current) : undefined,
        lines: looking ? showing.requests(current, request.number) : undefined,
        known: team === undefined ? undefined : knownOf(current, team),
        whole: wholeFor(current, seat),
        uses: usedPieces(current, seat),
        inside: seat.inside,
        from: request === undefined
          ? undefined
          : requestFromText({ number: request.number, at: dayAndTime(new Date(request.at)), by: request.by, user: request.from === 'user', team: request.team }),
        task: seat.task,
        // Those that came with the user's words are named there.
        pictures: seat.pictures.filter(path => both.words?.includes(`\`${path}\``) !== true),
        expected: seat.expected,
        shares: isShare(seat),
        first: looking ? lookFirstText(tools.takeOn) : taken,
      }
    },
    pictures,
    async picturesBefore(current, seat) {
      if (settings.judgePictures === undefined || seat.team === undefined) return undefined
      await records.settled()
      return {
        accepted: await keptPictures(current.dir, await readAccepted(join(current.dir, 'results'), seat.team)),
        last: await keptPictures(current.dir, seat.shown),
      }
    },
  }
}
