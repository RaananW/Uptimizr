# Main scene of the native client sample. Everything Uptimizr-specific a game has to write is
# here: start, stop, and one call per click. `uptimizr_client.gd` does the rest.
#
#   godot --path examples/godot-native-client -- --endpoint=http://127.0.0.1:4318 --project=<id>
#
# Add `--demo` for a scripted 8-second session that quits by itself (it works with --headless).
extends Node3D

const PICK_LENGTH := 1000.0

@onready var _camera: Camera3D = $Camera3D


func _ready() -> void:
	var args := {}
	for arg in OS.get_cmdline_user_args():
		var parts := arg.trim_prefix("--").split("=", true, 1)
		args[parts[0]] = parts[1] if parts.size() > 1 else ""
	# Hold the quit until the last batch is out.
	get_tree().auto_accept_quit = false
	if args.has("project"):
		# Not `localhost`: Godot tries IPv6 first, and the collector listens on IPv4 by default.
		UptimizrClient.start(args.get("endpoint", "http://127.0.0.1:4318"), args["project"], "native-room")
	else:
		push_warning("No --project=<id> given: running without analytics.")
	if args.has("demo"):
		_run_demo()


func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_CLOSE_REQUEST:
		_quit()


func _quit() -> void:
	await UptimizrClient.stop()
	get_tree().quit()


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		_click(event.position)


func _click(screen: Vector2) -> void:
	var from := _camera.project_ray_origin(screen)
	var to := from + _camera.project_ray_normal(screen) * PICK_LENGTH
	var hit := get_world_3d().direct_space_state.intersect_ray(PhysicsRayQueryParameters3D.create(from, to))
	if hit.is_empty():
		UptimizrClient.track_click(screen)
		return
	var object_name := String(hit.collider.name)
	UptimizrClient.track_click(screen, object_name, hit.position)
	UptimizrClient.track_pick(object_name, hit.position)


func _run_demo() -> void:
	# Look a little past each target, so no click lands in the middle of the screen.
	var stops := [[$Crate, Vector3(-1.5, 1, 0)], [$Orb, Vector3(1, -0.5, 0)], [$Crate, Vector3(-2, 0.5, 0)]]
	for stop: Array in stops:
		var target: Node3D = stop[0]
		var look_at_point: Vector3 = target.global_position + stop[1]
		var turn := create_tween()
		turn.tween_property(_camera, "global_transform", _camera.global_transform.looking_at(look_at_point), 1.5)
		await turn.finished
		await get_tree().create_timer(1.0).timeout
		await get_tree().physics_frame
		_click(_camera.unproject_position(target.global_position))
	UptimizrClient.track_custom("level_complete", {"level": 1, "deaths": 0})
	_quit()
