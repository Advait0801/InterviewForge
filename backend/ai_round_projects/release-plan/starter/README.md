# Release plan

Works out in which order the tasks of a release run, who does them when, and what depends on what.

    planner/models.py     Task and Plan
    planner/errors.py     everything the library raises
    planner/reader.py     reading a plan from text
    planner/order.py      the order the tasks run in
    planner/schedule.py   giving the tasks to workers
    planner/impact.py     what is held up when a task is late
    planner/report.py     text for people to read

## Rules

- A task can start only when everything it needs is done.
- When several tasks could be next, the one with the highest priority goes first. Between equal
  ones it's the one that was added to the plan first.
- A task may list the same need twice, for example when two people wrote it down. That means
  nothing more than listing it once.
- When tasks wait for each other in a circle, none of them can ever start. CycleError then names
  the tasks in the circle, and not the ones that only wait for it.
- A task that takes 0 minutes is a milestone: nobody works on it. It's done as soon as the last
  thing it needs is done, however busy the workers are.

## Tests

    python3 -m unittest discover -s tests -t .
