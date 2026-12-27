# uptimizr_client.gd: a minimal Uptimizr client for a native Godot 4 game (Apache-2.0).
#
# A sample to read and adapt, not a supported SDK. It posts events straight to a collector's
# `POST /api/v1/collect`, with no browser and no npm package. The guide that explains it:
# https://www.uptimizr.com/docs/connectors/write-your-own-client/
#
# Privacy (ADR 0003): the session id is random and lives in memory only. Don't store it, and
# don't send device ids, account names, IP addresses or typed text.
extends Node

signal _stopped

const SCHEMA_VERSION := "1.0"
const CLIENT_VERSION := "godot-native-sample/0.1.0"

const FLUSH_SECONDS := 5.0
const FLUSH_EVENTS := 50
const MAX_BATCH_EVENTS := 500  # The collector takes up to 1000 events and 1 MiB per request.
const MAX_QUEUE := 1000
const MAX_BACKOFF_SECONDS := 60.0
const POSE_SECONDS := 0.2
const PERF_SECONDS := 2.0
const LONG_FRAME_MS := 50.0

## Dropped first when the queue is full, so clicks and custom events survive an outage.
const SAMPLE_TYPES := ["camera_sample", "frame_perf"]

## Godot's rendering driver names, as the event schema spells them.
const GRAPHICS_APIS := {
	"vulkan": "vulkan",
	"d3d12": "d3d12",
	"metal": "metal",
	"opengl3": "opengl",
	"opengl3_es": "opengles",
	"opengl3_angle": "opengles",
}

var _endpoint := ""
var _project_id := ""
var _scene_id := ""
var _session_id := ""
var _stopping := false
var _last_call := 0  # Counts start() and stop() calls: the latest one wins.
var _started_unix_ms := 0
var _started_ticks_ms := 0

var _http: HTTPRequest
var _queue: Array[Dictionary] = []
var _in_flight := 0
var _since_flush := 0.0
var _retry_in := 0.0
var _failures := 0

var _last_frame_usec := 0
var _since_pose := 0.0
var _frame_ms: Array[float] = []
var _perf_window := 0.0


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	set_process(false)
	_http = HTTPRequest.new()
	_http.timeout = 10.0
	_http.request_completed.connect(_on_request_completed)
	add_child(_http)


## Start a session. Nothing is recorded or sent before this, so call it after the player has
## agreed to analytics if you ask them. While `stop()` is still sending, this waits for it, so
## `await` it before you track anything.
func start(endpoint: String, project_id: String, scene_id := "") -> void:
	_last_call += 1
	var call := _last_call
	if _stopping:
		await _stopped
		if call != _last_call:
			return
	if is_active():
		return
	_last_frame_usec = Time.get_ticks_usec()
	_since_pose = 0.0
	_perf_window = 0.0
	_frame_ms.clear()
	_endpoint = endpoint.trim_suffix("/") + "/api/v1/collect"
	_project_id = project_id
	_scene_id = scene_id
	_session_id = Crypto.new().generate_random_bytes(16).hex_encode()
	_started_unix_ms = int(Time.get_unix_time_from_system() * 1000.0)
	_started_ticks_ms = Time.get_ticks_msec()
	var graphics := {}
	var driver := RenderingServer.get_current_rendering_driver_name()
	if GRAPHICS_APIS.has(driver):
		graphics["api"] = GRAPHICS_APIS[driver]
	track("session_start", {
		"graphics": graphics,
		"connector": {
			"name": "godot-native",
			"version": Engine.get_version_info().string,
			# The engine's own frame. The data itself is already converted.
			"coordinateSystem": {"handedness": "right", "upAxis": "y", "unitScale": 1},
			"worldFrame": "canonical",
		},
	})
	set_process(true)


## End the session and wait for the last batch, for at most `timeout` seconds. Calling it again
## meanwhile waits for the same batch, so an impatient second click on the close button is safe.
func stop(timeout := 3.0) -> void:
	_last_call += 1
	if _stopping:
		await _stopped
		return
	if not is_active():
		return
	track("session_end", {"durationMs": _elapsed_ms(), "reason": "manual"})
	_session_id = ""
	_stopping = true
	_retry_in = 0.0  # Try once right away. After that, `_process` waits between retries as usual.
	var deadline := Time.get_ticks_msec() + int(timeout * 1000.0)
	while not _queue.is_empty() and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	if not _queue.is_empty():
		push_warning("[Uptimizr] session ended with %d events undelivered" % _queue.size())
	# Leave nothing behind for the next session, including a request that is still open.
	_http.cancel_request()
	_queue.clear()
	_in_flight = 0
	_retry_in = 0.0
	_failures = 0
	set_process(false)
	_stopping = false
	_stopped.emit()


func is_active() -> bool:
	return _session_id != ""


## Queue one event. Every event carries the same envelope.
func track(type: String, payload := {}) -> void:
	if not is_active():
		return
	var event := {
		"type": type,
		"projectId": _project_id,
		"sessionId": _session_id,
		"ts": _started_unix_ms + _elapsed_ms(),
		"sdkVersion": CLIENT_VERSION,
	}
	if _scene_id != "":
		event["sceneId"] = _scene_id
	event.merge(payload)
	_queue.append(event)
	_trim_queue()


func track_custom(event_name: String, props := {}) -> void:
	track("custom", {"name": event_name, "props": props})


## A pick on a named object. `point` is in Godot's world space.
func track_pick(object_name: String, point: Vector3) -> void:
	track("mesh_interaction", {"mesh": object_name, "kind": "pick", "point": to_wire(point)})


## A click at `screen` pixels, with what it hit, if anything.
func track_click(screen: Vector2, hit_name := "", hit_point := Vector3.ZERO) -> void:
	var size := get_viewport().get_visible_rect().size
	var at := (screen / size).clamp(Vector2.ZERO, Vector2.ONE)
	var payload := {"screen": [at.x, at.y], "button": 0, "source": "mouse"}
	if hit_name != "":
		payload["hitMesh"] = hit_name
		payload["hitPoint"] = to_wire(hit_point)
	track("pointer_click", payload)


## Godot's world space is right-handed. The wire frame is left-handed, so Z changes sign, for
## positions and directions alike.
static func to_wire(v: Vector3) -> Array:
	return [v.x, v.y, -v.z]


func _elapsed_ms() -> int:
	return Time.get_ticks_msec() - _started_ticks_ms


# `delta` follows `Engine.time_scale` and is capped on long frames, so slow motion would double the
# FPS and a freeze would vanish. Measure real time instead.
func _process(_delta: float) -> void:
	var now := Time.get_ticks_usec()
	var delta := (now - _last_frame_usec) / 1_000_000.0
	_last_frame_usec = now
	if is_active():
		_sample_pose(delta)
		_sample_perf(delta)
	_since_flush += delta
	if _retry_in > 0.0:
		_retry_in -= delta
	elif _stopping or _queue.size() >= FLUSH_EVENTS or _since_flush >= FLUSH_SECONDS:
		_flush()


func _notification(what: int) -> void:
	# The timer can stand still while a phone sleeps. Move the session on to the real time, but
	# never back, which would reorder it. The sleep is not a slow frame either.
	if what == NOTIFICATION_APPLICATION_RESUMED and is_active():
		var clock_ms := int(Time.get_unix_time_from_system() * 1000.0)
		_started_ticks_ms -= maxi(0, clock_ms - _started_unix_ms - _elapsed_ms())
		_last_frame_usec = Time.get_ticks_usec()


func _sample_pose(delta: float) -> void:
	_since_pose += delta
	var cam := get_viewport().get_camera_3d()
	if _since_pose < POSE_SECONDS or cam == null:
		return
	_since_pose = 0.0
	track("camera_sample", {
		"position": to_wire(cam.global_position),
		# A Godot camera looks along its local -Z.
		"direction": to_wire(-cam.global_basis.z.normalized()),
		"fov": deg_to_rad(cam.fov),
	})


func _sample_perf(delta: float) -> void:
	_frame_ms.append(delta * 1000.0)
	_perf_window += delta
	if _perf_window < PERF_SECONDS:
		return
	var frames := _frame_ms.size()
	_frame_ms.sort()
	var payload := {
		"fps": frames / _perf_window,
		"frameTimeMs": _perf_window * 1000.0 / frames,
		"frameTimeP95Ms": _frame_ms[mini(int(frames * 0.95), frames - 1)],
		"longFrames": _frame_ms.filter(func(ms: float) -> bool: return ms > LONG_FRAME_MS).size(),
	}
	var cam := get_viewport().get_camera_3d()
	if cam != null:
		payload["position"] = to_wire(cam.global_position)
	track("frame_perf", payload)
	_frame_ms.clear()
	_perf_window = 0.0


## Send the oldest events. One request at a time keeps them in order.
func _flush() -> void:
	if _in_flight > 0 or _queue.is_empty():
		return
	_since_flush = 0.0
	var batch := _queue.slice(0, MAX_BATCH_EVENTS)
	var body := JSON.stringify({"schemaVersion": SCHEMA_VERSION, "events": batch})
	var headers := ["Content-Type: application/json", "User-Agent: " + _user_agent()]
	_in_flight = batch.size()
	if _http.request(_endpoint, headers, HTTPClient.METHOD_POST, body) != OK:
		_in_flight = 0
		_back_off("the request could not start")


func _on_request_completed(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
	var sent := _in_flight
	_in_flight = 0
	# No answer, a server error, a timeout or a rate limit: keep the batch and try again.
	if result != HTTPRequest.RESULT_SUCCESS or code >= 500 or code == 408 or code == 429:
		_back_off("result %d, status %d" % [result, code])
		return
	# Any other answer is final. Sending a refused batch again gets the same answer.
	if code != 200:
		push_warning("[Uptimizr] batch refused (%d): %s" % [code, body.get_string_from_utf8()])
	_queue = _queue.slice(sent)
	_failures = 0


func _back_off(reason: String) -> void:
	if _failures == 0:
		push_warning("[Uptimizr] can't deliver to %s (%s), will retry" % [_endpoint, reason])
	_retry_in = minf(pow(2.0, _failures), MAX_BACKOFF_SECONDS)
	_failures += 1


## Keep memory bounded during an outage. The batch being sent is left alone.
func _trim_queue() -> void:
	while _queue.size() > MAX_QUEUE:
		var drop := _in_flight
		for i in range(_in_flight, _queue.size()):
			if _queue[i]["type"] in SAMPLE_TYPES:
				drop = i
				break
		_queue.remove_at(drop)


## The collector reads the operating system from this and never stores the string. Name the game
## and the system, never the player or the device.
func _user_agent() -> String:
	var os_name: String = {"macOS": "Macintosh", "iOS": "iPhone"}.get(OS.get_name(), OS.get_name())
	return "%s (%s)" % [CLIENT_VERSION, os_name]
