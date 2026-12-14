package com.getinfinitary.app.scene

import com.getinfinitary.kit.PhoneComputerPresence

/**
 * Grouping the crew animation by project (docs/crew-orbits.md, "Grouping by project"), while the computer's Appearance
 * groups it so: a port of the desktop's src/renderer/src/character/crew/crewGroups.ts (`groupPlanOf`, `groupOf`),
 * replayed against that rule's own readings in PhoneCrewGroupsTest.
 *
 * - A crewmate whose computer is away (out of reach, or not known to be in reach) stays in that computer's frozen group.
 * - The built-in projects, Scratch and the app's own workspace, always sit with the first mate.
 * - So does the middle project: the only project of the person's own with crew, else the phone's project focus, else none.
 * - Every other crewmate sits in its project's group.
 * - A crewmate whose project the board does not name yet keeps its computer's group.
 * - Groups of projects with a crewmate working, or that stopped less than `HOLD_SECONDS` ago, come first; each part keeps
 *   the board's order.
 */
object PhoneCrewGroups {
    const val HOME = "home"

    /** A project group's id is this, then the project's id: never a computer's id. */
    const val PREFIX = "project:"

    /** How long a project's group stays in front after its last working crewmate stops. */
    const val HOLD_SECONDS = 5.0 * 60

    data class Project(val id: String, val name: String, val builtIn: Boolean)
    data class Crew(val id: String, val computer: String, val away: Boolean, val working: Boolean)
    data class Group(val id: String, val name: String)
    data class Plan(
        /** The project that orbits the first mate at full size, or none. */
        val middle: String?,
        /** The projects with crew working now or held so, in the board's order. */
        val active: List<String>,
        /** The project groups that hold crew: active ones first, each part in the board's order. */
        val groups: List<Group>,
    )

    /** The five-minute holds, as the desktop's stage keeps them. A new scene has no history, so it holds nothing. */
    class Holds {
        private var working: Set<String> = emptySet()
        private var ends: Map<String, Double> = emptyMap()
        val projects: Set<String> get() = ends.keys
        /** When the next held project leaves the front; null while none is held. */
        val next: Double? get() = ends.values.minOrNull()

        /** Starts a hold for each project that stopped working, and ends the ones worked again or run out. */
        fun settle(now: Set<String>, time: Double) {
            val started = ends + (working - now).associateWith { time + HOLD_SECONDS }
            ends = started.filter { (project, end) -> project !in now && end > time }
            working = now
        }
    }

    /** Scratch (no repository) or the app's own workspace (a `personal` repository), as the desktop's `builtInProject`. */
    fun builtIn(project: SceneBoard.Project): Boolean = !project.repo || project.repoKind == "personal"

    /** The person's own projects with a crewmate working now on a computer in reach. */
    fun workingProjects(projects: List<Project>, projectOf: (String) -> String?, crew: List<Crew>): Set<String> {
        val own = projects.filter { !it.builtIn }.map { it.id }.toSet()
        return crew.filter { it.working && !it.away }.mapNotNull { projectOf(it.id) }.filter { it in own }.toSet()
    }

    /**
     * The plan for this roster, or null for grouping by computer: the switch is off, or the board names no projects.
     * `held` names the projects whose last working crewmate stopped less than `HOLD_SECONDS` ago.
     */
    fun plan(
        grouping: String, projects: List<Project>, projectOf: (String) -> String?, focus: String?, crew: List<Crew>,
        held: Set<String> = emptySet(),
    ): Plan? {
        if (grouping != "project" || projects.isEmpty()) return null
        val byId = LinkedHashMap<String, Project>(); for (p in projects) byId.putIfAbsent(p.id, p)
        val own = HashSet<String>()
        for (member in crew) if (!member.away) {
            val project = byId[projectOf(member.id) ?: ""]
            if (project != null && !project.builtIn) own += project.id
        }
        val focused = focus?.let { byId[it] }
        val middle = if (own.size == 1) own.first() else focused?.let { if (it.builtIn) null else it.id }
        val working = workingProjects(projects, projectOf, crew)
        val active = projects.map { it.id }.filter { it in own && (it in working || it in held) }
        val groups = projects.filter { it.id in own && it.id != middle }
        return Plan(middle, active, (groups.filter { it.id in active } + groups.filter { it.id !in active }).map { Group(PREFIX + it.id, it.name) })
    }

    /** The group a crewmate sits in under `plan`; a project the board does not name keeps its computer. */
    fun group(plan: Plan, projects: List<Project>, projectOf: (String) -> String?, member: Crew): String {
        if (member.away) return member.computer
        val project = projects.firstOrNull { it.id == projectOf(member.id) } ?: return member.computer
        return if (project.builtIn || project.id == plan.middle) HOME else PREFIX + project.id
    }

    private class Inputs(val projects: List<Project>, val projectOf: Map<String, String>, val crew: List<Crew>)

    /** The board's projects and these crewmates as the rule reads them. */
    private fun inputs(board: SceneBoard, tasks: List<SceneTask>, presence: List<PhoneComputerPresence>): Inputs {
        val projects = board.projects.map { Project(it.id, it.name, builtIn(it)) }
        val projectOf = HashMap<String, String>(); for (task in tasks) projectOf.putIfAbsent(task.id, task.projectId)
        val crew = tasks.map { task ->
            val computer = PhoneSceneRoster.computerID(task)
            Crew(task.id, computer, computer != HOME && presence.firstOrNull { it.id == computer }?.inReach != true, PhoneSceneRoster.working(task))
        }
        return Inputs(projects, projectOf, crew)
    }

    /** The projects working now on this board, for the holds. */
    fun working(board: SceneBoard?, tasks: List<SceneTask>, presence: List<PhoneComputerPresence>): Set<String> {
        if (board == null) return emptySet()
        val read = inputs(board, tasks, presence)
        return workingProjects(read.projects, { read.projectOf[it] }, read.crew)
    }

    /** Each active crewmate's group on this board, by task id, and the plan; null groups everyone by computer. */
    fun read(
        board: SceneBoard?, tasks: List<SceneTask>, presence: List<PhoneComputerPresence>, grouping: String, focus: String? = null,
        held: Set<String> = emptySet(),
    ): Pair<Plan, Map<String, String>>? {
        if (board == null) return null
        val read = inputs(board, tasks, presence)
        val projects = read.projects; val projectOf = read.projectOf; val crew = read.crew
        val plan = plan(grouping, projects, { projectOf[it] }, focus, crew, held) ?: return null
        val groups = LinkedHashMap<String, String>()
        for (member in crew) groups.putIfAbsent(member.id, group(plan, projects, { projectOf[it] }, member))
        return plan to groups
    }
}
