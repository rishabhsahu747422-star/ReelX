import type { AudioRhythmProfile } from './analysis'

export interface MusicBeatAlignment {
  sourceOffsetUs: number; alignedCuts: number; baselineAlignedCuts: number; candidateCuts: number
}

/** Align the start phase of a user-selected music bed to real hard cuts.
 * Only use beat-grid points corroborated by a nearby measured onset. Never
 * move video/audio dialogue, stretch the song, loop it, or shorten bed coverage.
 */
export function alignMusicToCuts(params: {
  cutsUs: readonly number[]; rhythm: AudioRhythmProfile | undefined; musicDurationUs: number;
  editDurationUs: number; frameUs: number
}): MusicBeatAlignment | null {
  const { rhythm } = params
  if (!rhythm || rhythm.estimatedBpm === null || rhythm.bpmConfidence < 0.45 ||
      !['music', 'mixed'].includes(rhythm.dominantContent) || rhythm.beatTimestampsUs.length < 4 ||
      !Number.isFinite(params.musicDurationUs) || params.musicDurationUs <= 0 || params.editDurationUs <= 0) return null
  const onsets = [...rhythm.onsetTimestampsUs].sort((a,b)=>a-b)
  const nearest = (sorted: readonly number[], x: number): number => {
    let lo=0, hi=sorted.length
    while(lo<hi){const mid=(lo+hi)>>1;if(sorted[mid]!<x)lo=mid+1;else hi=mid}
    return Math.min(lo<sorted.length?Math.abs(sorted[lo]!-x):Infinity,lo>0?Math.abs(sorted[lo-1]!-x):Infinity)
  }
  const beats = [...new Set(rhythm.beatTimestampsUs.filter(b => b >= 0 && b < params.musicDurationUs && nearest(onsets,b) <= 80_000))].sort((a,b)=>a-b)
  if (beats.length < 4) return null
  const coverage = Math.min(params.musicDurationUs, params.editDurationUs)
  const cuts = [...new Set(params.cutsUs.filter(c => c>0 && c<coverage))].sort((a,b)=>a-b)
  if (!cuts.length) return null
  const tolerance = Math.max(30_000, Math.min(70_000, params.frameUs))
  const offsets = new Set([0])
  const maxOffset = Math.min(750_000, Math.round(60_000_000 / rhythm.estimatedBpm), Math.max(0,params.musicDurationUs-coverage))
  for (const cut of cuts) {
    for (const beat of beats) {
      const offset=beat-cut
      if(offset>=0&&offset<=maxOffset) offsets.add(offset)
    }
  }
  const score = (offset:number) => {
    const distances=cuts.map(c=>nearest(beats,c+offset))
    return { count:distances.filter(d=>d<=tolerance).length, totalError:distances.reduce((s,d)=>s+Math.min(250_000,d),0) }
  }
  const baseline=score(0)
  let best=baseline, bestOffset=0
  for(const offset of offsets){
    const candidate=score(offset)
    if(candidate.count>best.count || (candidate.count===best.count&&candidate.count>baseline.count&&
      (candidate.totalError<best.totalError || (candidate.totalError===best.totalError&&offset<bestOffset)))){
      best=candidate;bestOffset=offset
    }
  }
  return {sourceOffsetUs:bestOffset,alignedCuts:best.count,baselineAlignedCuts:baseline.count,candidateCuts:cuts.length}
}
