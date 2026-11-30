
export function totalExpForLevel(level) {
    if (level <= 0) return 0
    return 500 * level * (level + 1)
}

export function findLevel(exp) {
    if (!exp || exp <= 0) return 0
    return Math.floor((Math.sqrt(250000 + 2000 * exp) - 500) / 1000)
}

export function getLevelProgress(exp = 0) {
    const currentExp = Math.max(0, typeof exp === 'number' ? exp : 0)
    const level = findLevel(currentExp)

    const minExpThisLevel = totalExpForLevel(level)
    const minExpNextLevel = totalExpForLevel(level + 1)

    const expEarnedThisLevel = currentExp - minExpThisLevel
    const expNeededForNextLevel = minExpNextLevel - minExpThisLevel
    const remainingExp = minExpNextLevel - currentExp

    const percent = Math.min(100, Math.max(0, Math.floor((expEarnedThisLevel / expNeededForNextLevel) * 100)))

    const filledLength = Math.round((10 * percent) / 100)
    const emptyLength = 10 - filledLength
    const bar = '█'.repeat(filledLength) + '░'.repeat(emptyLength)

    return {
        level,
        role: getRoleByLevel(level),
        totalExp: currentExp,
        minExpThisLevel,
        minExpNextLevel,
        expEarnedThisLevel,
        expNeededForNextLevel,
        remainingExp,
        percent,
        bar
    }
}

export function getRoleByLevel(level = 0) {
    const l = Math.max(0, level)

    if (l < 5)   return 'F-Rank • Civilian'
    if (l < 10)  return 'F-Rank • Trainee'

    if (l < 15)  return 'E-Rank • Scout'
    if (l < 20)  return 'E-Rank • Hunter'

    if (l < 25)  return 'D-Rank • Adventurer'
    if (l < 30)  return 'D-Rank • Pathfinder'

    if (l < 35)  return 'C-Rank • Mercenary'
    if (l < 40)  return 'C-Rank • Veteran'
    if (l < 45)  return 'C-Rank • Slayer'

    if (l < 50)  return 'B-Rank • Vanguard'
    if (l < 55)  return 'B-Rank • Knight'
    if (l < 60)  return 'B-Rank • Guardian'

    if (l < 70)  return 'A-Rank • Warlord'
    if (l < 80)  return 'A-Rank • Champion'
    if (l < 90)  return 'A-Rank • Conqueror'

    if (l < 100) return 'S-Rank • Hero'
    if (l < 120) return 'S-Rank • Overlord'

    if (l < 140) return 'SS-Rank • Legend'
    if (l < 160) return 'SS-Rank • Demigod'

    if (l < 180) return 'SSS-Rank • Monarch'
    if (l < 200) return 'SSS-Rank • Sovereign'
    return 'EX-Rank • Eternal'
}
