package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.PhoneTheme
import com.getinfinitary.app.Tabs
import com.getinfinitary.kit.PhoneRecord
import com.getinfinitary.kit.PhoneTask
import kotlinx.serialization.json.Json

/**
 * A task whose two cards hold what the phone test home's task-files fixture keeps (`raiseTaskFiles`,
 * tests/helpers/phoneTaskFiles.ts): the past card the letter, the gauge note and two pictures, the open card the same
 * letter, the repair form, the gauge picture again, a picture of its own, a recording and a sound clip.
 */
internal val HARBOUR_TASK: PhoneTask = PhoneTask.read(Json.parseToJsonElement(
    """
    {"id":"task-harbour","key":"INF-42","projectId":"p","kind":"work","title":"Fix the heating in flat 4","status":"idle",
     "createdAt":1764600000000,"startedAt":1764600100000,"blockedBy":[],
     "activityLog":[{"id":1,"at":1764600200000,"kind":"note","text":"Asked the landlord about the boiler."}],
     "cards":[
      {"id":"card-repair","kind":"decision","title":"Send the repair request?","state":"open","at":1764600300000,
       "files":[
        {"id":"f-letter","name":"letter-to-landlord.txt","bytes":1184,"sha256":"${"a".repeat(64)}"},
        {"id":"f-form","name":"repair-form.pdf","bytes":48211,"sha256":"${"b".repeat(64)}"}],
       "pictures":[
        {"src":"app-frame://images/gauge-${"0".repeat(32)}.png","alt":"The boiler's pressure gauge","width":1200,"height":800,"sha256":"${"c".repeat(64)}"},
        {"src":"app-frame://images/radiator-${"1".repeat(32)}.png","alt":"The cold radiator in the hall","width":1200,"height":800,"sha256":"${"d".repeat(64)}"},
        {"src":"app-frame://images/poster-${"2".repeat(32)}.png","alt":"The boiler starting","width":1200,"height":800,"sha256":"${"e".repeat(64)}",
         "demo":{"src":"app-frame://media/boiler-${"3".repeat(32)}.mp4","kind":"mp4","durationMs":6000,"sha256":"${"f".repeat(64)}","caption":"The boiler lights and goes out"}}],
       "sounds":[{"src":"app-frame://media/knock-${"4".repeat(32)}.m4a","caption":"The knocking in the pipes","durationMs":9000}]},
      {"id":"card-gauge","kind":"note","title":"The gauge reads low","state":"closed","ending":"answered","at":1764600250000,
       "files":[
        {"id":"f-letter-old","name":"letter-to-landlord.txt","bytes":1184,"sha256":"${"a".repeat(64)}"},
        {"id":"f-note","name":"gauge-note.txt","bytes":412,"sha256":"${"9".repeat(64)}"}],
       "pictures":[
        {"src":"app-frame://images/gauge-${"5".repeat(32)}.png","alt":"The boiler's pressure gauge","width":1200,"height":800,"sha256":"${"c".repeat(64)}"},
        {"src":"app-frame://images/valve-${"6".repeat(32)}.png","alt":"The filling valve under the boiler","width":1200,"height":800,"sha256":"${"8".repeat(64)}"}]}]}
    """.trimIndent(),
))

/** The record's tab strip for that task, as the record draws it. */
@Composable
fun RecordTabsPicture() = PhoneLook {
    Column(Modifier.fillMaxSize().background(LocalPalette.current.background).padding(PhoneTheme.space4)) {
        Tabs(PhoneRecord.tabs(HARBOUR_TASK, files = 0), "info") {}
    }
}
