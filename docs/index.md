---
layout: default
title: Woodworking planner
---

# Woodworking planner

**A free web app to plan a woodworking project and see it in 3D before you cut the first board.**
Everything is worked out on your own computer: no account and no online server.

## Try it

**[Open the planner](app/)**. It runs in your browser: the page is sent to you once, and everything
after that is worked out on your own computer. After the first visit it also works offline, and your
browser can install it like an app (look for Install in its menu or address bar).

## What it's for

For anyone building furniture or other projects from boards and sheet goods: lay the parts out in
3D, catch mistakes such as boards that overlap, and get the cut list before buying wood or cutting
anything.

## What it does

- **Parts in 3D.** Each part has its size and its wood, and you see it with wood colour and grain.
  Add, copy, delete and edit them.
- **Millimetres or inches.** Pick the unit in the top bar; a browser set to US English or US
  Spanish starts in inches. In inches every size is a fraction to the nearest 1/16 or 1/32
  (`3 1/2`), and you can type `3 1/2`, `6' 3"`, `6'-3"` or `89mm` in any size field. Pieces sized
  in inches get inch stock, screws by gauge and nails by penny size.
- **More than boards.** A part can be a board, a round disc, a dowel, a curved arc, a triangle or a
  free shape, and a board can have rounded or cut corners.
- **Free shapes.** Draw an outline point by point or in one freehand stroke, bend any edge into a
  curve, and fix it up in a drawing and a table of points side by side.
- **Place them by hand.** Drag a part along the floor or up and down, snap it flush against other
  parts, nudge it with the arrow keys, or turn it 90° at a time so it can face any way.
- **Catch mistakes by the true shape.** Parts that overlap are flagged, going by their real outline:
  a part sitting in the cut corner of another, or beside a disc, is not a clash, and parts that only
  touch are never flagged.
- **Join parts like the real thing.** Screw, nail, glue or pocket-screw two parts that touch, rest a
  shelf on shelf pins, with rows of extra holes if you want to move it later, or fix them with an angle bracket, a mending plate or a corner plate. Joined
  parts move and turn together.
- **Cut joints.** House a part in a dado, give it a mortise and tenon, or dowel it. The parts stay
  where they are and the cut list makes them longer or wider by what goes into the joint.
- **Doors that open and stop.** Hang a door or lid on butt, concealed or piano hinges and drag it
  open. It stops at the first part in its way and tells you which.
- **Drawers that pull out.** Put a drawer or tray on a pair of drawer runners and drag it out. The
  runners are sized from the drawer, and you are told when the gap beside it doesn't suit them.
  Give the runners a load rating and you are warned when the drawer and what rides on it weigh more.
- **Magnetic catches.** Hold a hinged door or arm shut against the piece it closes onto, such as a
  guitar neck clamp's arm on its second post. The catch is counted by pull force and the door still
  swings freely.
- **Hardware list.** Hinges, drawer runners, magnetic catches, brackets, plates, screws, pocket screws, nails, dowel pins and shelf pins are
  counted and sized from the parts they join, ready to take to the shop.
- **Cut list.** Identical parts of the same wood are grouped, each with the board size to cut it
  from, and totals for count, volume, face area, approximate weight and the overall size.
- **Cutting plan.** Lay every part onto boards and plywood sheets, of one or several stock sizes
  per wood, with saw kerf and edge trim, keeping the grain along the length (MDF has none, so its
  pieces may be turned unless you tick it), and see how many to buy and what is left over.
- **Show what you already own.** Tick Reference only on a part, such as a tool box on a shelf: it
  is drawn see-through, left out of the cut list, the cutting plan and the totals, and still checked
  for overlaps, so you see whether it fits. Rest it on a drawer and it slides out with it, and give
  it a weight to count it in the load on the drawer's runners.
- **Lock what's finished.** A locked part can't be moved, turned, resized or deleted by mistake.
- **Try it as built.** Turn on Use and only doors and drawers move: pull a tray out or swing a door
  open without dragging a shelf out of place. Nothing else can be changed until you turn it off.
- **Build guide, step by step.** Turn on Build and the app works out how to put it together, like
  flat-pack instructions: one step at a time, with the pieces built so far, this step's new pieces
  outlined, what to do, their cut sizes, the screws, pins and hinges to have ready, and the tools.
  It starts with what to drill and cut while the pieces still lie flat, such as shelf pin holes,
  with a dimensioned drawing of each piece.
  Doors and drawers made of several pieces are built on their own first, then fitted. Move a piece
  to an earlier or later step if you would rather build it another way, and print the whole guide
  as a booklet or save it as a PDF.
- **A bigger 3D view.** On a computer, hide the Parts list, the edit panel or the Cut list to give
  the 3D view their space, and bring each back with the same button.
- **Undo and redo** with Ctrl+Z and Ctrl+Shift+Z.
- **Your project stays yours.** It saves itself in the browser, and you can save and open it as a
  `.woodplan.json` file.
- **Works on slow computers.** Potato mode draws with fewer details to keep the view smooth.

It opens with an example bookshelf to look around in, in inch sizes when you pick inches.

## Known limitations

- Inch stock sizes and inch hardware are chosen by a piece's thickness, not by the unit showing: a
  3/4 in board gets them, an 18 mm board gets metric ones, shown in inches with `≈` in front.
  Fields and gauges show the nearest step, and you can type your own stock size.
- The unit is remembered by your browser, not saved in the project file.
- Joints are offered only between faces that meet square on, so two parts meeting on a slope, or a
  disc set inside a ring, are not offered for a joint. Two parts take one joint.
- A cut joint needs a board as the part that goes in.
- A free shape cannot have a hole.
- The cutting plan lays out the rectangle each part is cut from, so a free shape or a disc takes its
  whole box. Dowels are listed as rod, not laid out.

## Help and feedback

Found a bug or missing something? Email
**[woodworking.support@maksforge.com](mailto:woodworking.support@maksforge.com)**, or
[open an issue](https://github.com/maks-sredniawa/woodworking-planner/issues).

## Free, with an optional tip

The app is free. If it saves you a board or two, you can leave a tip on
[Buy Me a Coffee](https://buymeacoffee.com/maksforge).
