import InfinitaryKit

/// Grouping the crew animation by project (docs/crew-orbits.md, "Grouping by project"), while the computer's
/// Appearance groups it so: a port of the desktop's src/renderer/src/character/crew/crewGroups.ts (`groupPlanOf`,
/// `groupOf`), replayed against that rule's own readings in PhoneCrewGroupsTests.
///
/// - A crewmate whose computer is away (out of reach, or not known to be in reach) stays in that computer's frozen group.
/// - The built-in projects, Scratch and the app's own workspace, always sit with the first mate.
/// - So does the middle project: the only project of the person's own with crew, else the phone's project focus
///   (`PhoneProjectFocus`), else none.
/// - Every other crewmate sits in its project's group.
/// - A crewmate whose project the board does not name yet keeps its computer's group.
/// - Groups of projects with a crewmate working, or that stopped less than `holdSeconds` ago, come first; each part
///   keeps the board's order.
enum PhoneCrewGroups {
    static let home = "home"
    /// A project group's id is this, then the project's id: never a computer's id.
    static let prefix = "project:"
    /// How long a project's group stays in front after its last working crewmate stops.
    static let holdSeconds = 5.0 * 60

    struct Project: Equatable { let id: String; let name: String; let builtIn: Bool }
    struct Crew: Equatable { let id: String; let computer: String; let away: Bool; let working: Bool }
    struct Group: Equatable { let id: String; let name: String }
    struct Plan: Equatable {
        /// The project that orbits the first mate at full size, or none.
        let middle: String?
        /// The projects with crew working now or held so, in the board's order.
        let active: [String]
        /// The project groups that hold crew: active ones first, each part in the board's order.
        let groups: [Group]
    }
    /// The five-minute holds, as the desktop's stage keeps them. A new scene has no history, so it holds nothing.
    struct Holds {
        private var working: Set<String> = []
        private var ends: [String: Double] = [:]
        var projects: Set<String> { Set(ends.keys) }
        /// When the next held project leaves the front; nil while none is held.
        var next: Double? { ends.values.min() }
        /// Starts a hold for each project that stopped working, and ends the ones worked again or run out.
        mutating func settle(_ now: Set<String>, at time: Double) {
            for project in working.subtracting(now) { ends[project] = time + PhoneCrewGroups.holdSeconds }
            ends = ends.filter { !now.contains($0.key) && $0.value > time }
            working = now
        }
    }

    /// Scratch (no repository) or the app's own workspace (a `personal` repository), as the desktop's `builtInProject`.
    static func builtIn(_ project: PhoneBoard.Project) -> Bool { project.repo == nil || project.repo?.kind == "personal" }

    /// The person's own projects with a crewmate working now on a computer in reach.
    static func workingProjects(projects: [Project], projectOf: (String) -> String?, crew: [Crew]) -> Set<String> {
        let own = Set(projects.filter { !$0.builtIn }.map(\.id))
        return Set(crew.filter { $0.working && !$0.away }.compactMap { projectOf($0.id) }).intersection(own)
    }

    /// The plan for this roster, or nil for grouping by computer: the switch is off, or the board names no projects.
    /// `held` names the projects whose last working crewmate stopped less than `holdSeconds` ago.
    static func plan(grouping: String, projects: [Project], projectOf: (String) -> String?, focus: String?, crew: [Crew],
                     held: Set<String> = []) -> Plan? {
        guard grouping == "project", !projects.isEmpty else { return nil }
        let byID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var own = Set<String>()
        for member in crew where !member.away {
            if let project = byID[projectOf(member.id) ?? ""], !project.builtIn { own.insert(project.id) }
        }
        let focused = focus.flatMap { byID[$0] }
        let middle = own.count == 1 ? own.first : focused.flatMap { $0.builtIn ? nil : $0.id }
        let working = workingProjects(projects: projects, projectOf: projectOf, crew: crew)
        let active = projects.map(\.id).filter { own.contains($0) && (working.contains($0) || held.contains($0)) }
        let groups = projects.filter { own.contains($0.id) && $0.id != middle }
        return Plan(middle: middle, active: active,
                    groups: (groups.filter { active.contains($0.id) } + groups.filter { !active.contains($0.id) })
                        .map { Group(id: prefix + $0.id, name: $0.name) })
    }

    /// The group a crewmate sits in under `plan`; a project the board does not name keeps its computer.
    static func group(_ plan: Plan, projects: [Project], projectOf: (String) -> String?, _ member: Crew) -> String {
        if member.away { return member.computer }
        guard let project = projects.first(where: { $0.id == projectOf(member.id) }) else { return member.computer }
        return project.builtIn || project.id == plan.middle ? home : prefix + project.id
    }

    /// The board's projects and these crewmates as the rule reads them.
    private static func inputs(board: PhoneBoard, tasks: [PhoneTask], presence: [PhoneComputerPresence])
        -> (projects: [Project], projectOf: [String: String], crew: [Crew]) {
        let projects = board.projects.map { Project(id: $0.id, name: $0.name, builtIn: builtIn($0)) }
        let projectOf = Dictionary(tasks.map { ($0.id, $0.projectId) }, uniquingKeysWith: { first, _ in first })
        let crew = tasks.map { task -> Crew in
            let computer = PhoneSceneRoster.computerID(task)
            return Crew(id: task.id, computer: computer,
                        away: computer != home && presence.first { $0.id == computer }?.inReach != true,
                        working: PhoneSceneRoster.working(task))
        }
        return (projects, projectOf, crew)
    }

    /// The projects working now on this board, for the holds.
    static func working(board: PhoneBoard?, tasks: [PhoneTask], presence: [PhoneComputerPresence]) -> Set<String> {
        guard let board else { return [] }
        let read = inputs(board: board, tasks: tasks, presence: presence)
        return workingProjects(projects: read.projects, projectOf: { read.projectOf[$0] }, crew: read.crew)
    }

    /// Each active crewmate's group on this board, by task id, and the plan; nil groups everyone by computer.
    static func read(board: PhoneBoard?, tasks: [PhoneTask], presence: [PhoneComputerPresence], grouping: String,
                     focus: String? = nil, held: Set<String> = [])
        -> (plan: Plan, groups: [String: String])? {
        guard let board else { return nil }
        let (projects, projectOf, crew) = inputs(board: board, tasks: tasks, presence: presence)
        guard let plan = plan(grouping: grouping, projects: projects, projectOf: { projectOf[$0] }, focus: focus, crew: crew,
                              held: held)
        else { return nil }
        return (plan, Dictionary(crew.map { ($0.id, group(plan, projects: projects, projectOf: { projectOf[$0] }, $0)) },
                                 uniquingKeysWith: { first, _ in first }))
    }
}
